import { randomUUID } from 'node:crypto';
import { api } from '@openjim/contracts';
import { and, asc, eq, gt, gte, inArray } from 'drizzle-orm';
import type { z } from 'zod';
import type { Tx } from '../../db/client.js';
import { appointmentBookings, appointments, appointmentSeries, locations } from '../../db/schema.js';
import { emit } from '../../events/outbox.js';
import { badRequest, conflict, HttpError, notFound } from '../../lib/errors.js';
import { formatClock, formatDay } from '../../lib/format.js';
import { isUniqueViolation } from '../../lib/pg.js';
import { assertSameRequest, requestHash } from '../../lib/requests.js';
import { addDays, daysBetween, localDate, localTime, zonedTimeToUtc } from '../../lib/time.js';
import { refusals, spendEntitlement } from '../attendance.service.js';
import { requirePerson } from '../billing/person.js';
import type { BillingDeps } from '../billing/provider.js';
import { lockCoaches } from '../coaching/assignments.js';
import { missingRequiredDocuments, outlook, type Outlook } from '../eligibility.js';
import { assertLocation } from '../schedule.service.js';
import { cancelLocked, cutoffOf, liveBooking, othersIn, payWhenDue, putElsewhere, samePlace } from './booking.js';
import { asBooked, findShared, insertAppointment, judgeTimes, type Place } from './calendar.js';
import { assertPayable, chargeAt, emitBooked, moveMoney, payFor, UNPAID, visitOf, type AfterCommit, type AppointmentRow, type BookingRow, type PaidBy, type PaymentChoice } from './payment.js';
import { overlapping, timesOf } from './slots.js';
import { getType, type TypeRow } from './types.js';

/**
 * Appointments that repeat. A series is booked as separate appointments up front, so each holds the coach's time and is
 * booked, moved, canceled and paid for by the rules of any other. Several are changed together or not at all: whoever asks
 * has seen each date with what stands in its way, and anything they have not seen refuses the request.
 *
 * Locks follow calendar.ts. Everything about the dates is judged, with their appointments locked, before the first
 * membership or invoice is.
 */

type LocalTime = { date: string; time: string };
type Agreed = LocalTime & { accept: string[] };
type Problem = { message: string; canAccept: boolean };

const MAX_DAYS_AHEAD = 366;
const TOO_MANY = `A repeating appointment can go on for a year at most, with up to ${api.MAX_SERIES_DATES} dates`;

/** The dates of a repetition: the same weekday every so many weeks. */
function repetition({ startsOn, time, everyWeeks, end }: Extract<z.infer<typeof api.PreviewSeriesBody>['when'], { startsOn: string }>): LocalTime[] {
  if ('until' in end && end.until < startsOn) throw badRequest('Choose a last date after the first one');
  const count = 'times' in end ? end.times : Math.floor(daysBetween(startsOn, end.until) / (7 * everyWeeks)) + 1;
  if (count > api.MAX_SERIES_DATES) throw badRequest(TOO_MANY);
  return Array.from({ length: count }, (_, i) => ({ date: addDays(startsOn, i * 7 * everyWeeks), time }));
}

/** Said when a time falls into the hour the clocks skip or repeat; zonedTimeToUtc decides which instant is meant. */
function clockNote(startsAt: Date, time: string, zone: string): string | null {
  const wanted = formatClock(new Date(`2000-01-01T${time}:00Z`), 'UTC');
  if (localTime(startsAt, zone) !== time) return `The clocks go forward and skip ${wanted} that day, so it starts at ${formatClock(startsAt, zone)}`;
  const again = [30, 60].some((minutes) => localTime(new Date(startsAt.getTime() + minutes * 60_000), zone) === time);
  return again ? `The clocks go back and show ${wanted} twice that day. This is the first time` : null;
}

interface Moving {
  booking: BookingRow;
  appointment: AppointmentRow;
  /** Nobody else is in the appointment, so it moves along. */
  alone: boolean;
}

interface Wanted extends LocalTime {
  startsAt: Date;
  /** With the length and buffers it will have. */
  type: TypeRow;
  moving?: Moving;
}

interface Looked extends Wanted {
  problems: Problem[];
  /** The shared appointment it would join. */
  into?: AppointmentRow | undefined;
  outlook?: Outlook | undefined;
}

type Where = Omit<Place, 'startsAt'>;
/** With the person the dates are for. */
type Whose = Where & { personId: string };

const staying = ({ moving, startsAt }: Wanted, where: Where) => moving !== undefined && samePlace(moving.appointment, { ...where, startsAt });

/** Look at each date, soonest first, as it stands now. */
async function look(tx: Tx, where: Whose, type: TypeRow, dates: Array<LocalTime & { moving?: Moving }>, now: Date): Promise<{ zone: string; found: Looked[] }> {
  const { timezone: zone } = await assertLocation(tx, where.locationId);
  if (dates.some((d) => daysBetween(localDate(now, zone), d.date) > MAX_DAYS_AHEAD)) throw badRequest(TOO_MANY);
  const wanted: Wanted[] = dates
    .map((d) => ({ ...d, startsAt: zonedTimeToUtc(d.date, d.time, zone), type: d.moving?.alone ? asBooked(type, d.moving.appointment) : type }))
    .sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
  const moving = wanted.flatMap((x) => x.moving ?? []);
  const leaving = new Set(moving.filter((m) => m.alone).map((m) => m.appointment.id));
  const judged = await judgeTimes(tx, where, wanted, { now, leaving });
  const times = wanted.map((x) => timesOf(x.type, x.startsAt));

  const found: Looked[] = [];
  for (const [i, x] of wanted.entries()) {
    const problems: Problem[] = [];
    let into: AppointmentRow | undefined;
    if (times.slice(0, i).some((t) => overlapping(t, times[i]!))) problems.push({ message: 'Overlaps another of these dates', canAccept: false });
    if (!staying(x, where)) {
      const shared = type.capacity > 1 ? await findShared(tx, type, { ...where, startsAt: x.startsAt }) : undefined;
      if (shared && !leaving.has(shared.appointment.id)) {
        const own = await liveBooking(tx, shared.appointment.id, where.personId);
        const leaves = own !== undefined && moving.some((m) => m.booking.id === own.id);
        if (own && !leaves) problems.push({ message: 'Already booked into this appointment', canAccept: false });
        else if (shared.seatsLeft + Number(leaves) <= 0) problems.push({ message: 'This appointment is full', canAccept: false });
        else into = shared.appointment;
      } else {
        const { busy, issues } = judged[i]!;
        if (busy) problems.push({ message: busy, canAccept: false });
        problems.push(...issues.map((message) => ({ message, canAccept: true })));
      }
    }
    found.push({ ...x, problems, into });
  }
  return { zone, found };
}

/** Add what would pay for each date with a plan. A plan that has yet to renew is no problem; one that will not reach is. */
async function lookAtPlans(tx: Tx, where: Whose, found: Looked[], lock: boolean): Promise<void> {
  const ahead = await outlook(tx, where.personId, found.map((f) => visitOf({ typeId: f.type.id, startsAt: f.startsAt, locationId: where.locationId })), lock);
  for (const [i, f] of found.entries()) {
    const o = (f.outlook = ahead[i]!);
    if ('problem' in o) f.problems.push({ message: o.problem, canAccept: true });
  }
}

/** How many dates one refusal names. */
const DATES_NAMED = 3;

/** Refuse when a date has a problem that cannot be set aside, or that whoever asks has not been shown. */
function assertAgreed(found: Looked[], agreed: (f: Looked) => string[], zone: string): void {
  const news = found.flatMap((f) => {
    const seen = agreed(f);
    const open = f.problems.filter((p) => !p.canAccept || !seen.includes(p.message));
    return open.length ? [`${formatDay(f.startsAt, zone)}: ${open.map((p) => p.message.replace(/\.$/, '')).join(', ')}.`] : [];
  });
  if (!news.length) return;
  const more = news.length > DATES_NAMED ? ` And ${news.length - DATES_NAMED} more.` : '';
  throw new HttpError(409, 'dates_changed', `Nothing was changed, because something new stands in the way of these dates. ${news.slice(0, DATES_NAMED).join(' ')}${more} Look at the dates again.`);
}

const acceptedBy =
  (dates: Agreed[]) =>
  (f: Looked): string[] =>
    dates.find((d) => d.date === f.date && d.time === f.time)?.accept ?? [];

const shown = (f: Looked, zone: string, payment: string | null) => ({
  date: f.date,
  time: f.time,
  startsAt: f.startsAt.toISOString(),
  endsAt: timesOf(f.type, f.startsAt).endsAt.toISOString(),
  note: clockNote(f.startsAt, f.time, zone),
  problems: f.problems,
  payment,
});

// Booking --------------------------------------------------------------------------

export interface SeriesFor extends Where {
  personId: string;
  typeId: string;
  payment: PaymentChoice;
}

async function bookable(tx: Tx, input: SeriesFor): Promise<TypeRow> {
  const type = await getType(tx, input.typeId);
  if (!type.active) throw conflict(`${type.name} is no longer offered`);
  await requirePerson(tx, input.personId);
  await assertPayable(tx, type, input.personId, input.payment);
  return type;
}

function paymentWords(choice: PaymentChoice, { type, startsAt, outlook: o }: Looked, now: Date, zone: string): string | null {
  if (choice.type === 'plan') {
    if (!o || 'problem' in o) return null;
    if ('renewing' in o) return `${o.renewing}, once it has renewed`;
    return o.entitlement.usesCredit ? `One credit from ${o.entitlement.planName}` : `Covered by ${o.entitlement.planName}`;
  }
  if (choice.type === 'free' || type.priceAmount === 0) return 'Free';
  if (choice.type === 'manual') return 'Already paid';
  if (choice.type === 'later') return 'To be paid at the gym';
  const at = chargeAt(type, startsAt);
  return at <= now ? 'Charged now' : `Charged on ${formatDay(at, zone)}`;
}

export async function previewSeries(tx: Tx, { when, ...input }: SeriesFor & { when: z.infer<typeof api.PreviewSeriesBody>['when'] }, now: Date) {
  const type = await bookable(tx, input);
  const { zone, found } = await look(tx, input, type, 'dates' in when ? when.dates : repetition(when), now);
  if (input.payment.type === 'plan') await lookAtPlans(tx, input, found, false);
  return found.map((f) => shown(f, zone, paymentWords(input.payment, f, now, zone)));
}

/** What pays for one of the dates, or how it will be paid. */
async function paidByFor(tx: Tx, input: SeriesFor, { type, startsAt, outlook: o }: Looked, now: Date): Promise<PaidBy & Pick<BookingRow, 'payWith'>> {
  const choice = input.payment;
  if (choice.type === 'plan') return o && 'entitlement' in o ? { ...UNPAID, ...(await spendEntitlement(tx, o.entitlement)), payWith: null } : { ...UNPAID, payWith: 'plan' };
  if (choice.type === 'free' || choice.type === 'manual' || type.priceAmount === 0) {
    return { ...(await payFor(tx, type, { personId: input.personId, payment: choice, startsAt, locationId: input.locationId }, now)).paidBy, payWith: null };
  }
  return { ...UNPAID, paymentMethodId: choice.type === 'method' ? choice.paymentMethodId : null, payWith: choice.type };
}

export interface NewSeries extends SeriesFor {
  requestId: string;
  everyWeeks: number;
  dates: Agreed[];
  override: boolean;
  byUserId: string;
}

async function repeatedSeries(tx: Tx, { requestId, personId }: NewSeries, hash: string): Promise<string | undefined> {
  const [series] = await tx.select().from(appointmentSeries).where(eq(appointmentSeries.requestId, requestId));
  if (series) assertSameRequest(series, hash);
  if (series && series.personId !== personId) throw conflict('This request id was already used for something else');
  return series?.id;
}

/** Book all of the dates, or none. Returns the id of the series; sent again, the request gets the same. */
export async function bookSeries(tx: Tx, input: NewSeries, now: Date): Promise<string> {
  const hash = requestHash({
    personId: input.personId,
    typeId: input.typeId,
    coachUserId: input.coachUserId,
    locationId: input.locationId,
    payment: input.payment,
    everyWeeks: input.everyWeeks,
    // Without the problems that are accepted, as in a single booking: they only decide whether the same dates can be booked.
    dates: input.dates.map(({ date, time }) => ({ date, time })),
  });
  const earlier = await repeatedSeries(tx, input, hash);
  if (earlier) return earlier;
  const type = await bookable(tx, input);
  if (!input.override) {
    const missing = await missingRequiredDocuments(tx, input.personId);
    if (missing.length) throw refusals.waiverRequired(missing.map((d) => d.name));
  }
  await lockCoaches(tx, [input.coachUserId]);
  // The same request sent twice at once waited for the first here.
  const meanwhile = await repeatedSeries(tx, input, hash);
  if (meanwhile) return meanwhile;

  const { zone, found } = await look(tx, input, type, input.dates, now);
  if (input.payment.type === 'plan') await lookAtPlans(tx, input, found, true);
  assertAgreed(found, acceptedBy(input.dates), zone);

  const { orgId } = type;
  const { personId, everyWeeks, requestId, byUserId } = input;
  const [series] = await tx
    .insert(appointmentSeries)
    .values({ orgId, personId, everyWeeks, priceAmount: type.priceAmount, requestId, requestHash: hash, bookedByUserId: byUserId })
    .returning()
    .catch((err: unknown) => {
      throw isUniqueViolation(err) ? conflict('This request id was already used for something else') : err;
    });
  const seriesId = series!.id;
  const bookingIds: string[] = [];
  for (const f of found) {
    const paidBy = await paidByFor(tx, input, f, now);
    const appointment = f.into ?? (await insertAppointment(tx, type, { coachUserId: input.coachUserId, locationId: input.locationId, startsAt: f.startsAt }));
    const [booking] = await tx.insert(appointmentBookings).values({ orgId, appointmentId: appointment.id, personId, requestId: randomUUID(), bookedByUserId: byUserId, seriesId, ...paidBy }).returning();
    await emitBooked(tx, appointment, booking!, seriesId);
    bookingIds.push(booking!.id);
  }
  await emit(tx, orgId, 'appointment_series.booked', { seriesId, personId, bookingIds, byUserId });
  return seriesId;
}

/** Pay for those of a series that are due already when it is booked. A charge that fails leaves the price owed, as it does closer to later dates. */
export async function payWhatIsDue(deps: BillingDeps, orgId: string, seriesId: string, now: Date): Promise<void> {
  const waiting = await deps.db.withOrg(orgId, async (tx) =>
    tx
      .select({ id: appointmentBookings.id, startsAt: appointments.startsAt, typeId: appointments.typeId })
      .from(appointmentBookings)
      .innerJoin(appointments, eq(appointments.id, appointmentBookings.appointmentId))
      .where(and(eq(appointmentBookings.seriesId, seriesId), inArray(appointmentBookings.payWith, ['method', 'later'])))
      .orderBy(asc(appointments.startsAt)),
  );
  for (const { id, startsAt, typeId } of waiting) {
    if (chargeAt(await deps.db.withOrg(orgId, (tx) => getType(tx, typeId)), startsAt) > now) return;
    await moveMoney(deps, orgId, await deps.db.withOrg(orgId, (tx) => payWhenDue(tx, id, now)), now);
  }
}

// Changing --------------------------------------------------------------------------

type Which = { scope: z.infer<typeof api.SeriesScope> } | { bookingIds: string[] };

const placed = (tx: Tx) =>
  tx
    .select({ booking: appointmentBookings, appointment: appointments, zone: locations.timezone })
    .from(appointmentBookings)
    .innerJoin(appointments, eq(appointments.id, appointmentBookings.appointmentId))
    .innerJoin(locations, eq(locations.id, appointments.locationId));

/** Those of the series of a booking that are still to come, soonest first. */
async function remaining(tx: Tx, bookingId: string, which: Which, now: Date) {
  const [anchor] = await placed(tx).where(eq(appointmentBookings.id, bookingId));
  if (!anchor) throw notFound('Appointment not found');
  const { seriesId } = anchor.booking;
  if (!seriesId) throw conflict('This appointment does not repeat');
  const rows = await placed(tx)
    .where(
      and(
        eq(appointmentBookings.seriesId, seriesId),
        eq(appointmentBookings.status, 'booked'),
        gt(appointments.startsAt, now),
        'bookingIds' in which ? inArray(appointmentBookings.id, which.bookingIds) : which.scope === 'following' ? gte(appointments.startsAt, anchor.appointment.startsAt) : undefined,
      ),
    )
    .orderBy(asc(appointments.startsAt), asc(appointmentBookings.id));
  return { anchor, seriesId, rows };
}

/** The same, locked: the coaches by id, then the appointments, then the bookings. */
async function lockRemaining(tx: Tx, bookingId: string, which: Which, now: Date, alsoCoaches: string[] = []) {
  const peek = await remaining(tx, bookingId, which, now);
  const coaches = new Set([...peek.rows.map((r) => r.appointment.coachUserId), ...alsoCoaches]);
  const places = new Set(peek.rows.map((r) => r.appointment.id));
  await lockCoaches(tx, [...coaches]);
  if (places.size) {
    await tx.select({ id: appointments.id }).from(appointments).where(inArray(appointments.id, [...places])).orderBy(asc(appointments.id)).for('update');
    await tx.select({ id: appointmentBookings.id }).from(appointmentBookings).where(inArray(appointmentBookings.id, peek.rows.map((r) => r.booking.id))).orderBy(asc(appointmentBookings.id)).for('update');
  }
  const locked = await remaining(tx, bookingId, which, now);
  // One that went elsewhere while this waited is not locked there.
  if (!locked.rows.every((r) => places.has(r.appointment.id) && coaches.has(r.appointment.coachUserId))) {
    throw conflict('One of these appointments has just been changed. Look at them again and repeat what you wanted to do');
  }
  return locked;
}

const withOthers = async (tx: Tx, { booking, appointment }: Pick<Moving, 'booking' | 'appointment'>): Promise<Moving> => ({
  booking,
  appointment,
  alone: !(await othersIn(tx, appointment.id, booking.id)).length,
});

export interface Asking {
  userId: string;
  /** Refuses unless whoever asks is allowed to change the appointments of this coach. */
  mayChange: (coachUserId: string) => void;
}

function assertMayChange({ mayChange }: Asking, { anchor, rows }: Awaited<ReturnType<typeof remaining>>): void {
  mayChange(anchor.appointment.coachUserId);
  for (const r of rows) mayChange(r.appointment.coachUserId);
}

export async function previewSeriesMove(tx: Tx, bookingId: string, { when, ...where }: z.infer<typeof api.PreviewSeriesMoveBody>, asking: Asking, now: Date) {
  const found = await remaining(tx, bookingId, 'scope' in when ? when : { bookingIds: when.dates.map((d) => d.bookingId) }, now);
  assertMayChange(asking, found);
  const { anchor, rows } = found;
  if (!rows.length) return [];
  const dates: Array<LocalTime & { moving: Moving }> = [];
  for (const { booking, appointment, zone } of rows) {
    // As many days on as the one they started from.
    const to = 'scope' in when ? { date: addDays(when.date, daysBetween(localDate(anchor.appointment.startsAt, anchor.zone), localDate(appointment.startsAt, zone))), time: when.time } : when.dates.find((d) => d.bookingId === booking.id)!;
    dates.push({ date: to.date, time: to.time, moving: await withOthers(tx, { booking, appointment }) });
  }
  const looked = await look(tx, { ...where, personId: anchor.booking.personId }, await getType(tx, anchor.appointment.typeId), dates, now);
  return looked.found.map((f) => ({ ...shown(f, looked.zone, null), bookingId: f.moving!.booking.id, from: f.moving!.appointment.startsAt.toISOString() }));
}

/**
 * Move several of a series at once, or none. What paid for them goes on paying, as when staff move one, and what is to be
 * paid later follows their new time.
 */
export async function moveSeries(tx: Tx, bookingId: string, { dates, ...where }: z.infer<typeof api.MoveSeriesBody>, asking: Asking, now: Date): Promise<string> {
  const locked = await lockRemaining(tx, bookingId, { bookingIds: dates.map((d) => d.bookingId) }, now, [where.coachUserId]);
  assertMayChange(asking, locked);
  const { anchor, seriesId, rows } = locked;
  const byUserId = asking.userId;
  const byBooking = new Map(dates.map((d) => [d.bookingId, d]));
  if (rows.length !== byBooking.size) throw conflict('One of these appointments has been canceled or has started since you looked. Look at them again');
  const type = await getType(tx, anchor.appointment.typeId);
  const moving = [];
  for (const row of rows) {
    const { date, time } = byBooking.get(row.booking.id)!;
    moving.push({ date, time, moving: await withOthers(tx, row) });
  }
  const { personId, orgId } = anchor.booking;
  const { zone, found } = await look(tx, { ...where, personId }, type, moving, now);
  assertAgreed(found, (f) => byBooking.get(f.moving!.booking.id)!.accept, zone);

  const changed = found.filter((f) => !staying(f, where));
  if (!changed.length) return seriesId;
  // Each makes room for the one that takes its place: those that go to a later time from the last, others from the first.
  if (changed[0]!.startsAt > changed[0]!.moving!.appointment.startsAt) changed.reverse();
  for (const { moving: m, startsAt, into } of changed) {
    try {
      await putElsewhere(tx, { ...m!, type }, { ...where, startsAt }, { alone: m!.alone, into, byUserId, seriesId });
    } catch (err) {
      const crossing = isUniqueViolation(err) || (err instanceof HttpError && err.code === 'slot_taken');
      throw crossing ? conflict('Some of these dates take the place of others in the series. Move them in two steps') : err;
    }
  }
  await emit(tx, orgId, 'appointment_series.rescheduled', {
    seriesId,
    personId,
    moved: changed.map(({ moving: m, startsAt }) => ({
      bookingId: m!.booking.id,
      coachUserId: where.coachUserId,
      startsAt: startsAt.toISOString(),
      previousCoachUserId: m!.appointment.coachUserId,
      previousStartsAt: m!.appointment.startsAt.toISOString(),
    })),
    byUserId,
  });
  return seriesId;
}

const byPlan = (b: BookingRow) => b.subscriptionId !== null || b.payWith === 'plan';

/** Cancel several of a series, each as if it were canceled by itself. Those that are over or canceled stay as they are. */
export async function cancelSeries(
  tx: Tx,
  bookingId: string,
  { scope, applyPolicy }: z.infer<typeof api.CancelSeriesBody>,
  asking: Asking,
  now: Date,
): Promise<AfterCommit & { seriesId: string }> {
  const locked = await lockRemaining(tx, bookingId, { scope }, now);
  assertMayChange(asking, locked);
  const { anchor, seriesId, rows } = locked;
  const byUserId = asking.userId;
  if (!rows.length) return { seriesId };
  const type = await getType(tx, anchor.appointment.typeId);
  const after: Required<Pick<AfterCommit, 'attempts'>> & { refundOf: string[] } = { attempts: [], refundOf: [] };
  // Memberships are locked before invoices.
  for (const { booking, appointment } of [...rows.filter((r) => byPlan(r.booking)), ...rows.filter((r) => !byPlan(r.booking))]) {
    const late = applyPolicy && now > cutoffOf(type, appointment.startsAt);
    const { attempts = [], refundOf = [] } = await cancelLocked(tx, { appointment, booking, type }, { byUserId, late, seriesId }, now);
    after.attempts.push(...attempts);
    after.refundOf.push(...refundOf);
  }
  await emit(tx, anchor.booking.orgId, 'appointment_series.canceled', { seriesId, personId: anchor.booking.personId, bookingIds: rows.map((r) => r.booking.id), byUserId });
  return { seriesId, ...after };
}
