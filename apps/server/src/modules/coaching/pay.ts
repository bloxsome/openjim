import { minorToDecimal, type api } from '@openjim/contracts';
import { and, asc, desc, eq, gte, inArray, isNotNull, lte, sql, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import type { Tx } from '../../db/client.js';
import { coachNotes, coachPayRates, coachProfiles, orgs, payCorrections, payLines, payPeriods } from '../../db/schema.js';
import { emit } from '../../events/outbox.js';
import { alreadySent, badRequest, conflict, HttpError, notFound } from '../../lib/errors.js';
import { toCsv } from '../../lib/csv.js';
import { formatDates } from '../../lib/format.js';
import { addDays, localDate, localTime } from '../../lib/time.js';
import { orgTimezone } from '../timezone.js';

/**
 * Hours and pay. An open period is worked out from the schedule every time it
 * is looked at. Closing it writes down every line with the names, times and
 * rates of that moment, and from then on only those are read, so nothing that
 * happens to the schedule afterwards can change a figure that was exported.
 */

export type PeriodRow = typeof payPeriods.$inferSelect;
type Days = Pick<PeriodRow, 'startsOn' | 'endsOn'>;
type PayLine = z.infer<typeof api.PayLine>;
type PayReport = z.infer<typeof api.PayReport>;

const MAX_PERIOD_DAYS = 92;

/** Rates, corrections and closing depend on one another, so a gym's changes to them are made one at a time. */
const lockPay = (tx: Tx, orgId: string) => tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`pay:${orgId}`}, 0))`);

async function currencyOf(tx: Tx, orgId: string): Promise<string> {
  return (await tx.select({ currency: orgs.defaultCurrency }).from(orgs).where(eq(orgs.id, orgId)))[0]!.currency;
}

/** The last day whose figures are final, if any. */
async function closedThrough(tx: Tx): Promise<string | undefined> {
  const [last] = await tx.select({ endsOn: payPeriods.endsOn }).from(payPeriods).where(isNotNull(payPeriods.closedAt)).orderBy(desc(payPeriods.endsOn)).limit(1);
  return last?.endsOn;
}

// What a coach is paid -----------------------------------------------------------

export async function privateSide(tx: Tx, orgId: string, userId: string): Promise<z.infer<typeof api.CoachPrivate>> {
  const [note] = await tx.select().from(coachNotes).where(eq(coachNotes.userId, userId));
  const rates = await tx.select().from(coachPayRates).where(eq(coachPayRates.userId, userId)).orderBy(desc(coachPayRates.effectiveFrom), asc(coachPayRates.role));
  const closed = await closedThrough(tx);
  return {
    notes: note?.notes ?? '',
    currency: await currencyOf(tx, orgId),
    rates: rates.map((r) => ({ id: r.id, role: r.role, basis: r.basis, amount: r.amount, effectiveFrom: r.effectiveFrom, removable: !closed || r.effectiveFrom > closed })),
  };
}

export async function addRate(tx: Tx, orgId: string, userId: string, body: z.infer<typeof api.AddPayRateBody>, byUserId: string): Promise<void> {
  await lockPay(tx, orgId);
  const closed = await closedThrough(tx);
  if (closed && body.effectiveFrom <= closed) throw conflict(`Pay is closed through ${closed}. Choose a later date for this rate`);
  const [row] = await tx.insert(coachPayRates).values({ orgId, userId, ...body, createdBy: byUserId }).onConflictDoNothing().returning();
  if (!row) throw conflict('There is already a rate from that day. Remove it first');
}

export async function removeRate(tx: Tx, orgId: string, userId: string, rateId: string): Promise<void> {
  await lockPay(tx, orgId);
  const [rate] = await tx.select().from(coachPayRates).where(and(eq(coachPayRates.id, rateId), eq(coachPayRates.userId, userId)));
  if (!rate) throw notFound('Rate not found');
  const closed = await closedThrough(tx);
  if (closed && rate.effectiveFrom <= closed) throw conflict('A closed period has used this rate. Add a new one from a later day instead');
  await tx.delete(coachPayRates).where(eq(coachPayRates.id, rateId));
}

// Periods ------------------------------------------------------------------------

export const toPeriod = (p: PeriodRow) => ({ id: p.id, startsOn: p.startsOn, endsOn: p.endsOn, currency: p.currency, closedAt: p.closedAt?.toISOString() ?? null });

export async function getPeriod(tx: Tx, periodId: string): Promise<PeriodRow> {
  const [period] = await tx.select().from(payPeriods).where(eq(payPeriods.id, periodId));
  if (!period) throw notFound('Pay period not found');
  return period;
}

export async function createPeriod(tx: Tx, orgId: string, { startsOn, endsOn }: { startsOn: string; endsOn: string }): Promise<PeriodRow> {
  if (endsOn < startsOn) throw badRequest('The last day must not be before the first');
  if (endsOn > addDays(startsOn, MAX_PERIOD_DAYS - 1)) throw badRequest(`A pay period can be at most ${MAX_PERIOD_DAYS} days long`);
  await lockPay(tx, orgId);
  const [clash] = await tx.select().from(payPeriods).where(and(lte(payPeriods.startsOn, endsOn), gte(payPeriods.endsOn, startsOn))).limit(1);
  if (clash) throw conflict(`This overlaps the period ${formatDates(clash.startsOn, clash.endsOn)}`);
  const [period] = await tx.insert(payPeriods).values({ orgId, startsOn, endsOn, currency: await currencyOf(tx, orgId) }).returning();
  return period!;
}

export async function removePeriod(tx: Tx, orgId: string, periodId: string): Promise<void> {
  await lockPay(tx, orgId);
  const period = await getPeriod(tx, periodId);
  if (period.closedAt) throw conflict('A closed period cannot be removed');
  const [correction] = await tx.select({ id: payCorrections.id }).from(payCorrections).where(eq(payCorrections.periodId, periodId)).limit(1);
  if (correction) throw conflict('This period has corrections, so it cannot be removed');
  await tx.delete(payPeriods).where(eq(payPeriods.id, periodId));
}

/** Classes with each of their coaches, and appointments. Someone who did not come leaves the coach's time taken all the same. */
const COACHED = sql`(
  select s.id, s.org_id, s.location_id, s.starts_at, s.ends_at, s.status, s.name, c.user_id, c.role, (select count(*)::int from checkins i where i.session_id = s.id) as attended
  from class_sessions s
  join lateral (
    select s.coach_user_id as user_id, 'lead' as role where s.coach_user_id is not null
    union all select a.user_id, 'assistant' from class_session_assistants a where a.session_id = s.id
  ) c on true
  union all
  select a.id, a.org_id, a.location_id, a.starts_at, a.ends_at, a.status, t.name, a.coach_user_id, 'appointment', (select count(*)::int from checkins i where i.appointment_id = a.id)
  from appointments a join appointment_types t on t.id = a.type_id
)`;

/** The day of a class or appointment on the calendar of its location. */
const LOCAL_DAY = sql`(s.starts_at at time zone l.timezone)::date`;

/** What takes place on a calendar day of its own location that falls in the period. The first bounds, a day wider, are for the index on the time. */
const inPeriod = (p: Days) =>
  sql`s.status = 'scheduled' and s.starts_at >= ${`${addDays(p.startsOn, -1)}T00:00:00Z`}::timestamptz and s.starts_at < ${`${addDays(p.endsOn, 2)}T00:00:00Z`}::timestamptz
    and ${LOCAL_DAY} between ${p.startsOn}::date and ${p.endsOn}::date`;

/**
 * Everything someone coached in the period, as the calendar has it now, with what it pays. It counts once it is over.
 * Each rate holds until the next one of that coach and role, so the rates are matched once instead of looked up for every line.
 */
const coachedIn = (p: Days, now: Date) => sql`(
  select s.org_id, s.user_id, s.id, s.name, l.name as location, l.timezone, s.starts_at, ${LOCAL_DAY} as day, s.role,
    (extract(epoch from s.ends_at - s.starts_at) / 60)::int as minutes, s.attended, r.basis, r.amount as rate,
    (case r.basis
      when 'class' then r.amount
      when 'head' then r.amount::bigint * s.attended
      when 'hour' then round(r.amount * extract(epoch from s.ends_at - s.starts_at) / 3600)
    end)::float8 as amount
  from ${COACHED} s
  join locations l on l.id = s.location_id
  left join (
    select org_id, user_id, role, basis, amount, effective_from, lead(effective_from) over (partition by org_id, user_id, role order by effective_from) as until
    from coach_pay_rates
  ) r on r.org_id = s.org_id and r.user_id = s.user_id and r.role = s.role
    and ${LOCAL_DAY} >= r.effective_from and (r.until is null or ${LOCAL_DAY} < r.until)
  where ${inPeriod(p)} and s.ends_at <= ${now.toISOString()}::timestamptz
)`;

async function linesFromSchedule(tx: Tx, p: Days, now: Date): Promise<PayLine[]> {
  const result = await tx.execute<Omit<PayLine, 'startsAt'> & { startsAt: string } & Record<string, unknown>>(sql`
    select c.user_id as "userId", k.name as "coachName", c.id as "sessionId", c.name as "className", c.location, c.timezone, c.starts_at as "startsAt", c.role,
      c.minutes, c.attended, c.basis, c.rate, c.amount
    from ${coachedIn(p, now)} c join coach_profiles k on k.org_id = c.org_id and k.user_id = c.user_id
    order by k.name, c.user_id, c.starts_at, c.id`);
  return result.rows.map((r) => ({ ...r, startsAt: new Date(r.startsAt).toISOString() }));
}

async function linesFromRecord(tx: Tx, p: PeriodRow): Promise<PayLine[]> {
  const rows = await tx.select().from(payLines).where(eq(payLines.periodId, p.id)).orderBy(asc(payLines.coachName), asc(payLines.userId), asc(payLines.startsAt), asc(payLines.sessionId));
  return rows.map(({ id: _id, orgId: _orgId, periodId: _periodId, startsAt, ...line }) => ({ ...line, startsAt: startsAt.toISOString() }));
}

export async function payReport(tx: Tx, period: PeriodRow, now: Date): Promise<PayReport> {
  const lines = period.closedAt ? await linesFromRecord(tx, period) : await linesFromSchedule(tx, period, now);
  const corrections = await tx.select().from(payCorrections).where(eq(payCorrections.periodId, period.id)).orderBy(asc(payCorrections.createdAt), asc(payCorrections.id));

  const totals = new Map<string, PayReport['totals'][number]>();
  const totalOf = (userId: string, coachName: string) => {
    let t = totals.get(userId);
    if (!t) totals.set(userId, (t = { userId, coachName, classes: 0, minutes: 0, attended: 0, classAmount: 0, correctionAmount: 0, amount: 0, unrated: 0 }));
    return t;
  };
  for (const line of lines) {
    const t = totalOf(line.userId, line.coachName);
    t.classes += 1;
    t.minutes += line.minutes;
    t.attended += line.attended;
    t.classAmount += line.amount ?? 0;
    if (line.amount === null) t.unrated += 1;
  }
  for (const c of corrections) {
    const t = totalOf(c.userId, c.coachName);
    t.minutes += c.minutes;
    t.correctionAmount += c.amount;
  }
  for (const t of totals.values()) t.amount = t.classAmount + t.correctionAmount;

  const uncoached = period.closedAt
    ? []
    : (
        await tx.execute<{ sessionId: string; className: string; startsAt: string; timezone: string }>(sql`
          select s.id as "sessionId", s.name as "className", s.starts_at as "startsAt", l.timezone
          from class_sessions s join locations l on l.id = s.location_id
          where ${inPeriod(period)} and s.ends_at <= ${now.toISOString()}::timestamptz and s.coach_user_id is null
          order by s.starts_at, s.id limit 200`)
      ).rows.map((r) => ({ ...r, startsAt: new Date(r.startsAt).toISOString() }));

  return {
    period: toPeriod(period),
    totals: [...totals.values()].sort((a, b) => a.coachName.localeCompare(b.coachName)),
    lines,
    corrections: corrections.map((c) => ({
      id: c.id,
      userId: c.userId,
      coachName: c.coachName,
      minutes: c.minutes,
      amount: c.amount,
      reason: c.reason,
      createdAt: c.createdAt.toISOString(),
    })),
    uncoached,
  };
}

/** What a coach did in one role from one of the days asked for until the next, or a correction of it, in one currency. */
export interface Work extends Pick<PayLine, 'userId' | 'coachName' | 'minutes' | 'attended'> {
  /** The last of these days there was something on. */
  day: string;
  currency: string;
  role: PayLine['role'] | 'correction';
  /** How many classes or appointments. */
  lines: number;
  amount: number;
  /** Those of them without a rate. */
  unrated: number;
}

/**
 * The same figures for any days, whatever pay periods there are: closed ones
 * from their record, all other days from the schedule. A correction belongs to
 * a period and not to a day, so it goes with the last day of its period.
 *
 * They are added up in the database from each of `starts` to the next, because
 * a year of classes is a great many lines to read one by one.
 */
export async function workBetween(tx: Tx, orgId: string, { startsOn, endsOn }: Days, starts: string[], now: Date): Promise<Work[]> {
  const periods = await tx.select().from(payPeriods).where(and(lte(payPeriods.startsOn, endsOn), gte(payPeriods.endsOn, startsOn))).orderBy(asc(payPeriods.startsOn));
  const usual = await currencyOf(tx, orgId);
  const currencyOn = (day: string) => periods.find((p) => p.startsOn <= day && p.endsOn >= day)?.currency ?? usual;
  // Periods can differ in currency, so nothing is added up across the start or the end of one.
  const cuts = sql.param([...new Set([...starts, ...periods.flatMap((p) => [p.startsOn, addDays(p.endsOn, 1)])])].sort());
  const addedUp = (lines: SQL, more = sql``) => sql`(
    select org_id, user_id, role, to_char(max(day), 'YYYY-MM-DD') as day, count(*)::int as lines, sum(minutes)::int as minutes, sum(attended)::int as attended,
      coalesce(sum(amount), 0)::float8 as amount, (count(*) filter (where amount is null))::int as unrated ${more}
    from ${lines} c group by org_id, user_id, role, width_bucket(day, ${cuts}::date[])
  )`;
  const work: Work[] = [];
  const add = async (from: SQL) => {
    const { rows } = await tx.execute<Omit<Work, 'currency'> & Record<string, unknown>>(sql`
      select w.user_id as "userId", name as "coachName", role, day, lines, minutes, attended, amount, unrated from ${from} order by name, w.user_id, day`);
    for (const row of rows) work.push({ ...row, currency: currencyOn(row.day) });
  };
  const openDays = async (from: string, to: string) => {
    if (from > to) return;
    const scheduled = addedUp(coachedIn({ startsOn: from, endsOn: to }, now));
    await add(sql`${scheduled} w join coach_profiles k on k.org_id = w.org_id and k.user_id = w.user_id`);
  };

  const closed = periods.filter((p) => p.closedAt);
  let next = startsOn;
  for (const period of closed) {
    await openDays(next, addDays(period.startsOn, -1));
    next = addDays(period.endsOn, 1);
  }
  await openDays(next, endsOn);
  if (closed.length) {
    const recorded = sql`(
      select * from (select l.*, (starts_at at time zone timezone)::date as day from pay_lines l where period_id = any(${sql.param(closed.map((p) => p.id))}::uuid[])) l
      where day between ${startsOn}::date and ${endsOn}::date
    )`;
    // A period was closed in one go, so each coach has one name in it.
    await add(sql`${addedUp(recorded, sql`, max(coach_name) as name`)} w`);
  }

  const ending = new Map(periods.filter((p) => p.endsOn <= endsOn).map((p) => [p.id, p]));
  for (const c of ending.size ? await tx.select().from(payCorrections).where(inArray(payCorrections.periodId, [...ending.keys()])) : []) {
    const { endsOn: day, currency } = ending.get(c.periodId)!;
    work.push({ userId: c.userId, coachName: c.coachName, role: 'correction', day, currency, lines: 1, minutes: c.minutes, attended: 0, amount: c.amount, unrated: 0 });
  }
  return work;
}

export async function correct(tx: Tx, orgId: string, periodId: string, body: z.infer<typeof api.AddPayCorrectionBody>, byUserId: string): Promise<void> {
  await lockPay(tx, orgId);
  const period = await getPeriod(tx, periodId);
  const [earlier] = await tx.select().from(payCorrections).where(eq(payCorrections.requestId, body.requestId));
  if (earlier) {
    const { userId, minutes, amount, reason } = body;
    const same = earlier.periodId === periodId && earlier.userId === userId && earlier.minutes === minutes && earlier.amount === amount && earlier.reason === reason;
    if (!same) throw alreadySent();
    return;
  }
  if (period.closedAt) throw conflict('This period is closed. Enter the correction in the next one');
  const [coach] = await tx.select({ name: coachProfiles.name }).from(coachProfiles).where(eq(coachProfiles.userId, body.userId));
  if (!coach) throw notFound('Coach not found');
  await tx.insert(payCorrections).values({ orgId, periodId, coachName: coach.name, createdBy: byUserId, ...body });
}

export async function closePeriod(tx: Tx, orgId: string, periodId: string, opts: { allowMissingRates: boolean; byUserId: string }, now: Date): Promise<void> {
  await lockPay(tx, orgId);
  const period = await getPeriod(tx, periodId);
  if (period.closedAt) return;
  const running = await tx.execute(sql`
    select 1 from ${COACHED} s join locations l on l.id = s.location_id
    where ${inPeriod(period)} and s.ends_at > ${now.toISOString()}::timestamptz limit 1`);
  if (running.rows.length || period.endsOn >= localDate(now, await orgTimezone(tx, orgId))) throw conflict('This period is not over yet. Close it once its last class or appointment has ended');

  const lines = await linesFromSchedule(tx, period, now);
  const unrated = [...new Set(lines.filter((l) => l.amount === null).map((l) => l.coachName))];
  if (unrated.length && !opts.allowMissingRates) {
    throw new HttpError(409, 'missing_rates', `Some of the work has no pay rate: ${unrated.join(', ')}. Add the rates, or close the period with only their hours`);
  }
  for (let i = 0; i < lines.length; i += 500) {
    await tx.insert(payLines).values(lines.slice(i, i + 500).map((l) => ({ ...l, orgId, periodId, startsAt: new Date(l.startsAt) })));
  }
  await tx.update(payPeriods).set({ closedAt: now, closedBy: opts.byUserId }).where(eq(payPeriods.id, periodId));
  await emit(tx, orgId, 'pay_period.closed', { periodId, startsOn: period.startsOn, endsOn: period.endsOn });
}

// Export ---------------------------------------------------------------------------

const BASIS = { class: 'per class', hour: 'per hour', head: 'per person' } as const;

const hours = (minutes: number) => Number((minutes / 60).toFixed(2));

/** One row per class and correction, or one per coach. Both come from the same report, so they add up to the same. */
export function exportCsv({ period, totals, lines, corrections }: PayReport, view: 'classes' | 'coaches'): string {
  const money = (minor: number | null) => (minor === null ? null : Number(minorToDecimal(minor, period.currency)));
  if (view === 'coaches') {
    return toCsv([
      ['Coach', 'Classes', 'Hours', 'People', 'Class pay', 'Corrections', 'Total', 'Currency', 'Classes without a rate'],
      ...totals.map((t) => [t.coachName, t.classes, hours(t.minutes), t.attended, money(t.classAmount), money(t.correctionAmount), money(t.amount), period.currency, t.unrated]),
    ]);
  }
  return toCsv([
    ['Coach', 'Kind', 'Date', 'Start', 'Class', 'Location', 'Role', 'Minutes', 'People', 'Paid', 'Rate', 'Amount', 'Currency', 'Reason'],
    ...lines.map((l) => {
      const startsAt = new Date(l.startsAt);
      const basis = l.basis && BASIS[l.basis];
      return [
        l.coachName, l.role === 'appointment' ? 'appointment' : 'class', localDate(startsAt, l.timezone), localTime(startsAt, l.timezone), l.className, l.location, l.role,
        l.minutes, l.attended, basis, money(l.rate), money(l.amount), period.currency, null,
      ];
    }),
    ...corrections.map((c) => [c.coachName, 'correction', null, null, null, null, null, c.minutes, null, null, null, money(c.amount), period.currency, c.reason]),
  ]);
}

export const listPeriods = (tx: Tx): Promise<PeriodRow[]> => tx.select().from(payPeriods).orderBy(desc(payPeriods.startsOn)).limit(200);

export async function saveNotes(tx: Tx, orgId: string, userId: string, notes: string): Promise<void> {
  if (!notes) {
    await tx.delete(coachNotes).where(eq(coachNotes.userId, userId));
    return;
  }
  await tx
    .insert(coachNotes)
    .values({ orgId, userId, notes })
    .onConflictDoUpdate({ target: [coachNotes.orgId, coachNotes.userId], set: { notes, updatedAt: sql`now()` } });
}
