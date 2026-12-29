import type { DomainEvent, EventPayload, EventType } from '@openjim/contracts';
import { and, asc, eq, inArray, ne } from 'drizzle-orm';
import type { Config } from '../../config.js';
import type { Tx } from '../../db/client.js';
import { appointmentBookings, appointments, invoices, orgMembers, people, users } from '../../db/schema.js';
import type { EventSubscriber, SubscriberDeps } from '../../events/subscribers.js';
import { formatAmount, formatClock, formatDay } from '../../lib/format.js';
import { findTaxRate } from '../billing/invoices.js';
import { totalOf } from '../billing/tax.js';
import { nameOf } from '../families/relations.js';
import type { NotificationFacts } from '../messaging/push.js';
import type { MergeData } from '../messaging/render.js';
import { agreedPrice, chargeLeadMinutes, paymentsOf, type AppointmentRow, type BookingRow, type PaymentView } from './payment.js';
import { duration, termsOf } from './types.js';
import { bookingRows } from './views.js';

type Handlers = { [T in EventType]?: (event: DomainEvent, payload: EventPayload<T>) => Promise<void> };
type Zone = { name: string; timezone: string };

const when = (at: Date, { timezone }: Zone) => `${formatDay(at, timezone)} at ${formatClock(at, timezone)}`;

const loadAll = (tx: Tx, bookingIds: string[]) => bookingRows(tx, inArray(appointmentBookings.id, bookingIds)).orderBy(asc(appointments.startsAt));
type Loaded = Awaited<ReturnType<typeof loadAll>>[number];
const load = async (tx: Tx, bookingId: string): Promise<Loaded | undefined> => (await loadAll(tx, [bookingId]))[0];

/** What messages to a client say about their appointment, and where they can look at it. */
export async function appointmentData(tx: Tx, config: Config, bookingId: string) {
  const row = (await load(tx, bookingId))!;
  const { booking, appointment: a, type, coach, location } = row;
  return {
    row,
    fields: {
      type: type.name,
      date: formatDay(a.startsAt, location.timezone),
      time: formatClock(a.startsAt, location.timezone),
      location: location.name,
      coach: `With ${coach.name}`,
    },
    link: { url: `${config.publicWebUrl}${booking.guestToken ? `/booking/${booking.guestToken}` : '/member/appointments'}` },
  };
}

async function invoiceOf(tx: Tx, id: string | null) {
  return id ? (await tx.select().from(invoices).where(eq(invoices.id, id)))[0] : undefined;
}

/** What a booking of a series costs that has no invoice yet, tax included. */
async function amountToCome(tx: Tx, { booking, type }: Loaded): Promise<string> {
  return formatAmount(totalOf((await agreedPrice(tx, booking.seriesId!))!, await findTaxRate(tx, type.taxRateId)), type.currency);
}

async function howPaid(tx: Tx, row: Loaded, paid: PaymentView): Promise<string> {
  const { booking, type } = row;
  const invoice = await invoiceOf(tx, booking.invoiceId);
  switch (paid.kind) {
    case 'credit':
      return `This uses one credit of ${paid.planName}.`;
    case 'membership':
      return `This is included in ${paid.planName}.`;
    case 'unpaid':
      return `To be paid at the gym: ${invoice ? formatAmount(invoice.amount, invoice.currency) : await amountToCome(tx, row)}.`;
    case 'planned':
      return paid.chargeAt
        ? `Your payment method is charged ${await amountToCome(tx, row)}, ${duration(chargeLeadMinutes(type))} before the appointment.`
        : `This will be covered by ${paid.planName} once it has renewed.`;
    case 'uncovered':
      return `No membership or pack covers this yet. ${paid.problem}`;
    case 'pending':
      return `Your payment of ${formatAmount(invoice!.amount, invoice!.currency)} is being processed.`;
    default:
      return '';
  }
}

/** What becomes of the credit or money of a canceled booking. */
async function whatComesBack(tx: Tx, { booking }: Loaded, paid: PaymentView): Promise<string> {
  const fee = await invoiceOf(tx, booking.feeInvoiceId);
  const parts: string[] = [];
  if (booking.creditHeld) parts.push('It was too late to cancel at no cost, so your credit is not returned.');
  else if (paid.kind === 'credit') parts.push('Your credit has been returned.');
  else if (booking.refundDue || paid.kind === 'refunded') parts.push('Your payment is being returned to you.');
  else if (paid.kind === 'paid' || paid.kind === 'pending') parts.push('It was too late to cancel at no cost, so your payment is not returned.');
  if (fee) parts.push(`There is a fee of ${formatAmount(fee.amount, fee.currency)} for canceling late.`);
  return parts.join(' ');
}

const paymentOf = async (tx: Tx, booking: BookingRow) => (await paymentsOf(tx, [booking])).get(booking.id)!;

/** One sentence for each of several bookings, with those that are the same said once. */
async function forEach(tx: Tx, rows: Loaded[], sentence: (tx: Tx, row: Loaded, paid: PaymentView) => Promise<string>): Promise<string> {
  const payments = await paymentsOf(tx, rows.map((r) => r.booking));
  const counted = new Map<string, number>();
  for (const row of rows) {
    const words = await sentence(tx, row, payments.get(row.booking.id)!);
    counted.set(words, (counted.get(words) ?? 0) + 1);
  }
  return [...counted]
    .filter(([words]) => words)
    .map(([words, count]) => (rows.length === 1 ? words : `${count === rows.length ? 'For each of them' : `For ${count} of them`}: ${words}`))
    .join('\n');
}

const dateList = (dates: Array<{ at: Date; location: Zone }>) => dates.map(({ at, location }) => `- ${when(at, location)}`).join('\n');

// Whoever has left the staff hears no more about its clients.
const staffMember = async (tx: Tx, userId: string) =>
  (await tx.select({ email: users.email, name: users.name }).from(orgMembers).innerJoin(users, eq(users.id, orgMembers.userId)).where(eq(orgMembers.userId, userId)))[0];

interface Client {
  id: string;
  name: string;
}
const clientOf = (person: { id: string; firstName: string; lastName: string }): Client => ({ id: person.id, name: nameOf(person) });

/** Locked until they are written about: whoever deletes their account at the same time has to find that. */
const clientsOf = async (tx: Tx, appointmentId: string, only?: Partial<Pick<BookingRow, 'canceledAt'>>) =>
  (
    await tx
      .select({ id: people.id, firstName: people.firstName, lastName: people.lastName })
      .from(appointmentBookings)
      .innerJoin(people, eq(people.id, appointmentBookings.personId))
      .where(
        and(eq(appointmentBookings.appointmentId, appointmentId), only?.canceledAt ? eq(appointmentBookings.canceledAt, only.canceledAt) : ne(appointmentBookings.status, 'canceled')),
      )
      .orderBy(asc(appointmentBookings.createdAt))
      .for('key share', { of: people })
  ).map(clientOf);

const clientById = async (tx: Tx, personId: string): Promise<Client> => {
  const [person] = await tx.select({ id: people.id, firstName: people.firstName, lastName: people.lastName }).from(people).where(eq(people.id, personId)).for('key share');
  return clientOf(person!);
};

const isAhead = (a: AppointmentRow, p: { coachUserId: string; startsAt: string }) =>
  a.startsAt.getTime() > Date.now() && a.startsAt.toISOString() === p.startsAt && a.coachUserId === p.coachUserId;

const ownDates = (rows: Loaded[]) => rows.map((row) => ({ coachUserId: row.appointment.coachUserId, at: row.appointment.startsAt, row }));

/** How the client and the coaches are written to. */
function senders({ config, messenger }: Pick<SubscriberDeps, 'config' | 'messenger'>) {
  const toClient = (tx: Tx, event: DomainEvent, template: string, booking: BookingRow, data: MergeData, push: NotificationFacts) =>
    messenger.enqueue(tx, event.orgId, { template: { key: template }, personId: booking.personId, key: `${template}:${booking.id}:${event.id}`, data, push });

  /** Tell each coach about their dates of a series, unless it was their own doing. */
  async function toCoachesOfSeries(
    tx: Tx,
    event: DomainEvent,
    template: string,
    about: { seriesId: string; personId: string; byUserId: string | null },
    dates: Array<{ coachUserId: string; at: Date; row: Loaded }>,
  ): Promise<void> {
    for (const userId of new Set(dates.map((d) => d.coachUserId))) {
      const coach = userId === about.byUserId ? undefined : await staffMember(tx, userId);
      if (!coach) continue;
      const client = await clientById(tx, about.personId);
      const theirs = dates.filter((d) => d.coachUserId === userId);
      await messenger.enqueue(tx, event.orgId, {
        template: { key: template },
        to: { address: coach.email, name: coach.name, userId },
        aboutPersonId: client.id,
        key: `${template}:${about.seriesId}:${event.id}:${userId}`,
        push: { until: theirs.at(-1)!.at },
        data: {
          appointment: { type: theirs[0]!.row.type.name, dates: dateList(theirs.map((d) => ({ at: d.at, location: d.row.location }))), client: client.name },
          link: { url: `${config.publicWebUrl}/coaching` },
        },
      });
    }
  }

  const toClientOfSeries = (tx: Tx, event: DomainEvent, template: string, byUserId: string | null, rows: Loaded[], more: Record<string, string> = {}) =>
    toClient(tx, event, template, rows[0]!.booking, {
      appointment: {
        type: rows[0]!.type.name,
        dates: dateList(rows.map((r) => ({ at: r.appointment.startsAt, location: r.location }))),
        location: rows[0]!.location.name,
        coach: `With ${rows[0]!.coach.name}`,
        ...more,
      },
      link: { url: `${config.publicWebUrl}/member/appointments` },
    }, { byUserId, until: rows.at(-1)!.appointment.startsAt });

  /** Tell a coach, unless it was their own doing. What happens to several clients in one go is one message. */
  async function toCoach(
    tx: Tx,
    event: DomainEvent,
    template: string,
    to: { userId: string; byUserId: string | null },
    about: { row: Loaded; clients: Client[]; startsAt?: string; before?: string },
  ): Promise<void> {
    if (to.userId === to.byUserId) return;
    const coach = await staffMember(tx, to.userId);
    if (!coach) return;
    const { appointment: a, type, location } = about.row;
    await messenger.enqueue(tx, event.orgId, {
      template: { key: template },
      to: { address: coach.email, name: coach.name, userId: to.userId },
      // One of several does not take the news of the others along when they leave.
      ...(about.clients.length === 1 ? { aboutPersonId: about.clients[0]!.id } : {}),
      key: `${template}:${a.id}:${event.occurredAt}:${to.userId}`,
      push: { until: about.startsAt ? new Date(about.startsAt) : a.startsAt },
      data: {
        appointment: {
          type: type.name,
          when: when(about.startsAt ? new Date(about.startsAt) : a.startsAt, location),
          before: about.before ? when(new Date(about.before), location) : '',
          location: location.name,
          client: about.clients.map((c) => c.name).join(', '),
        },
        link: { url: `${config.publicWebUrl}/coaching` },
      },
    });
  }

  return { toClient, toClientOfSeries, toCoach, toCoachesOfSeries };
}

/**
 * Confirmations and changes, to the client and to the coach. Each is sent only
 * while its news is still true: whoever was moved since hears about that instead.
 */
export function appointmentMessages({ db, config, messenger }: SubscriberDeps): EventSubscriber {
  const { toClient, toClientOfSeries, toCoach, toCoachesOfSeries } = senders({ config, messenger });

  /** Tell about a booking of its own, if it is still ahead and at the time and with the coach the event speaks of. */
  const whileCurrent = (
    event: DomainEvent,
    p: { bookingId: string; coachUserId: string; startsAt: string; seriesId?: string | undefined },
    tell: (tx: Tx, now: Awaited<ReturnType<typeof appointmentData>>) => Promise<void>,
  ) =>
    db.withOrg(event.orgId, async (tx) => {
      // Each date of a series that is booked or moved with others is part of the message about them.
      if (p.seriesId) return;
      const row = await load(tx, p.bookingId);
      if (row?.booking.status === 'booked' && isAhead(row.appointment, p)) await tell(tx, await appointmentData(tx, config, p.bookingId));
    });

  const handlers: Handlers = {
    'appointment_series.booked': (event, p) =>
      db.withOrg(event.orgId, async (tx) => {
        const rows = (await loadAll(tx, p.bookingIds)).filter((r) => r.booking.status === 'booked' && r.appointment.startsAt.getTime() > Date.now());
        if (!rows.length) return;
        await toClientOfSeries(tx, event, 'appointment.series_booked', p.byUserId, rows, { payment: await forEach(tx, rows, howPaid), terms: termsOf(rows[0]!.type, false) });
        await toCoachesOfSeries(tx, event, 'coach.series_booked', p, ownDates(rows));
      }),

    'appointment_series.rescheduled': (event, p) =>
      db.withOrg(event.orgId, async (tx) => {
        const moves = new Map(p.moved.map((m) => [m.bookingId, m]));
        const rows = (await loadAll(tx, [...moves.keys()])).filter((r) => r.booking.status === 'booked' && isAhead(r.appointment, moves.get(r.booking.id)!));
        if (!rows.length) return;
        await toClientOfSeries(tx, event, 'appointment.series_moved', p.byUserId, rows);
        const gained = (r: Loaded) => moves.get(r.booking.id)!.previousCoachUserId !== r.appointment.coachUserId;
        await toCoachesOfSeries(tx, event, 'coach.series_moved', p, ownDates(rows.filter((r) => !gained(r))));
        await toCoachesOfSeries(tx, event, 'coach.series_booked', p, ownDates(rows.filter(gained)));
        const lost = rows.filter(gained).map((row) => {
          const { previousCoachUserId, previousStartsAt } = moves.get(row.booking.id)!;
          return { coachUserId: previousCoachUserId, at: new Date(previousStartsAt), row };
        });
        await toCoachesOfSeries(tx, event, 'coach.series_canceled', p, lost);
      }),

    'appointment_series.canceled': (event, p) =>
      db.withOrg(event.orgId, async (tx) => {
        const rows = (await loadAll(tx, p.bookingIds)).filter((r) => r.booking.status === 'canceled' && r.appointment.startsAt.getTime() > Date.now());
        if (!rows.length) return;
        await toClientOfSeries(tx, event, 'appointment.series_canceled', p.byUserId, rows, { payment: await forEach(tx, rows, whatComesBack) });
        await toCoachesOfSeries(tx, event, 'coach.series_canceled', p, ownDates(rows));
      }),

    'appointment.booked': (event, p) =>
      whileCurrent(event, p, async (tx, { row, fields, link }) => {
        await toClient(tx, event, 'appointment.confirmed', row.booking, { appointment: { ...fields, payment: await howPaid(tx, row, await paymentOf(tx, row.booking)), terms: termsOf(row.type, row.booking.guestToken !== null) }, link }, { byUserId: p.byUserId, until: row.appointment.startsAt });
        await toCoach(tx, event, 'coach.appointment_booked', { userId: p.coachUserId, byUserId: p.byUserId }, { row, clients: [await clientById(tx, p.personId)] });
      }),

    'appointment.rescheduled': (event, p) =>
      whileCurrent(event, p, async (tx, { row, fields, link }) => {
        await toClient(tx, event, 'appointment.rescheduled', row.booking, { appointment: fields, link }, { byUserId: p.byUserId, until: row.appointment.startsAt });
        const clients = await clientsOf(tx, p.appointmentId);
        const { byUserId } = p;
        if (p.previousCoachUserId === p.coachUserId) {
          await toCoach(tx, event, 'coach.appointment_moved', { userId: p.coachUserId, byUserId }, { row, clients, before: p.previousStartsAt });
        } else {
          await toCoach(tx, event, 'coach.appointment_booked', { userId: p.coachUserId, byUserId }, { row, clients });
          await toCoach(tx, event, 'coach.appointment_canceled', { userId: p.previousCoachUserId, byUserId }, { row, clients, startsAt: p.previousStartsAt });
        }
      }),

    'appointment.canceled': (event, p) =>
      db.withOrg(event.orgId, async (tx) => {
        // As a date of a series that is canceled with others, it is part of the message about them.
        if (p.seriesId) return;
        const { row, fields, link } = await appointmentData(tx, config, p.bookingId);
        if (row.booking.status !== 'canceled' || !isAhead(row.appointment, p)) return;
        await toClient(tx, event, 'appointment.canceled', row.booking, { appointment: { ...fields, payment: await whatComesBack(tx, row, await paymentOf(tx, row.booking)) }, link }, { byUserId: p.byUserId, until: row.appointment.startsAt });
        const clients = await clientsOf(tx, p.appointmentId, { canceledAt: row.booking.canceledAt });
        await toCoach(tx, event, 'coach.appointment_canceled', { userId: p.coachUserId, byUserId: p.byUserId }, { row, clients });
      }),

    'appointment.payment_failed': (event, p) =>
      db.withOrg(event.orgId, async (tx) => {
        const { row, fields, link } = await appointmentData(tx, config, p.bookingId);
        if (row.appointment.startsAt.getTime() > Date.now()) await toClient(tx, event, 'appointment.payment_failed', row.booking, { appointment: fields, link }, { until: row.appointment.startsAt });
      }),
  };

  return {
    name: 'appointment-messages',
    events: Object.keys(handlers) as EventType[],
    async handle(event) {
      const handler = handlers[event.type] as ((event: DomainEvent, payload: DomainEvent['payload']) => Promise<void>) | undefined;
      await handler?.(event, event.payload);
    },
  };
}
