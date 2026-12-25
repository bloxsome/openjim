import { LATE_CANCEL_HOURS, METRICS } from '@openjim/contracts';
import { sql } from 'drizzle-orm';
import { loadStints, runsOn } from './memberships.js';
import { daysBetween } from '../../lib/time.js';
import { bucketIndex } from './range.js';
import { column, metric, query, ratio, sum, atLocations, type ReportContext, type ReportDefinition, type Row } from './report.js';

/** Fewer classes than this say little about a time slot. */
const LOW_FILL = { rate: 0.4, minClasses: 3 } as const;
const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
/** "18:30" to "6:30 PM", as everywhere else. */
const clock = (time: string) => {
  const colon = time.indexOf(':');
  const hour = Number(time.slice(0, colon));
  return `${hour % 12 || 12}${time.slice(colon)} ${hour < 12 ? 'AM' : 'PM'}`;
};
const HOURS = Array.from({ length: 24 }, (_, hour) => clock(`${hour}:00`));

interface HeldClass {
  name: string;
  coach: string | null;
  day: string;
  /** 1 = Monday ... 7 = Sunday, at the location. */
  weekday: number;
  time: string;
  capacity: number;
  booked: number;
  attended: number;
  lateCancels: number;
  waitlisted: number;
  missed: number;
}

/** Every class of the range that has ended, with what became of its bookings. */
const heldClasses = (ctx: ReportContext): Promise<HeldClass[]> =>
  ctx.once('classes', async () => (await classesOfBoth(ctx)).filter(({ day }) => day >= ctx.range.from && day <= ctx.range.to));

const classesOfBoth = (ctx: ReportContext): Promise<HeldClass[]> =>
  ctx.shared('classes', () =>
    query<HeldClass>(
      ctx.tx,
      sql`with held as materialized (
          select s.id, s.name, u.name as coach, s.capacity, s.starts_at, s.starts_at at time zone l.timezone as local
          from class_sessions s left join locations l on l.id = s.location_id left join users u on u.id = s.coach_user_id
          where s.status = 'scheduled' and s.ends_at <= ${ctx.now.toISOString()}::timestamptz
            and ${atLocations({ ...ctx, range: ctx.both }, sql`s.starts_at`, sql`s.location_id`)}
        ), bookings as (
          select r.session_id,
            count(*) filter (where r.status = 'booked') as booked,
            count(*) filter (where r.status = 'booked' and c.session_id is not null) as attended,
            count(*) filter (where r.status = 'canceled' and r.booked_at is not null
              and r.canceled_at > h.starts_at - make_interval(hours => ${LATE_CANCEL_HOURS})) as late,
            count(*) filter (where r.booked_at is distinct from r.created_at) as waitlisted,
            count(*) filter (where r.booked_at is null) as missed
          from held h join reservations r on r.session_id = h.id
          left join checkins c on c.session_id = r.session_id and c.person_id = r.person_id
          group by r.session_id
        )
        select h.name, h.coach, to_char(h.local, 'YYYY-MM-DD') as day, extract(isodow from h.local)::int as weekday, to_char(h.local, 'HH24:MI') as time, h.capacity,
          coalesce(b.booked, 0)::int as booked, coalesce(b.attended, 0)::int as attended, coalesce(b.late, 0)::int as "lateCancels",
          coalesce(b.waitlisted, 0)::int as waitlisted, coalesce(b.missed, 0)::int as missed
        from held h left join bookings b on b.session_id = h.id`,
    ),
  );

interface VisitCount {
  day: string;
  weekday: number;
  hour: number;
  method: string;
  visits: number;
}

const checkinsIn = (ctx: ReportContext) => sql`checkins c left join locations l on l.id = c.location_id
  where ${atLocations(ctx, sql`c.checked_in_at`, sql`c.location_id`)}`;

const visitCounts = (ctx: ReportContext): Promise<VisitCount[]> =>
  ctx.once('visits', () =>
    query<VisitCount>(
      ctx.tx,
      sql`select to_char(local, 'YYYY-MM-DD') as day, extract(isodow from local)::int as weekday, extract(hour from local)::int as hour, method, count(*)::int as visits
        from (select date_trunc('hour', c.checked_in_at at time zone l.timezone) as local, c.method from ${checkinsIn(ctx)}) v group by local, method`,
    ),
  );

const visitors = (ctx: ReportContext): Promise<Map<string, number>> =>
  ctx.once('visitors', async () => {
    const rows = await query<{ personId: string; visits: number }>(ctx.tx, sql`select c.person_id as "personId", count(*)::int as visits from ${checkinsIn(ctx)} group by c.person_id`);
    return new Map(rows.map((r) => [r.personId, r.visits]));
  });

function outcome(classes: HeldClass[]) {
  const booked = sum(classes, (c) => c.booked);
  const listed = classes.filter((c) => c.attended > 0);
  const listedBookings = sum(listed, (c) => c.booked);
  const noShows = listedBookings - sum(listed, (c) => c.attended);
  return {
    classes_held: classes.length,
    fill_rate: ratio(booked, sum(classes, (c) => c.capacity)),
    booked,
    attended: sum(classes, (c) => c.attended),
    no_shows: noShows,
    no_show_rate: ratio(noShows, listedBookings),
    late_cancels: sum(classes, (c) => c.lateCancels),
    waitlisted: sum(classes, (c) => c.waitlisted),
    waitlist_missed: sum(classes, (c) => c.missed),
  };
}

/** A table of classes put together by something they have in common, in the order given or the emptiest first. */
const fillBy = (title: string, label: string, keyOf: (c: HeldClass) => string, order?: string[]) => async (ctx: ReportContext) => {
  const rows = [...Map.groupBy(await heldClasses(ctx), keyOf)].map(([key, classes]) => ({ key, ...outcome(classes) }));
  rows.sort((a, b) => (order ? order.indexOf(a.key) - order.indexOf(b.key) : a.fill_rate! - b.fill_rate! || a.key.localeCompare(b.key)));
  return {
    title,
    note: null,
    chart: { type: 'bars' as const, y: ['fill_rate'] },
    columns: [column('key', label), metric('fill_rate'), metric('classes_held'), column('booked', 'Booked', 'count'), metric('attended'), metric('no_show_rate'), metric('late_cancels')],
    rows,
  };
};

export const attendanceReport: ReportDefinition = {
  headline: ['visits', 'fill_rate', 'no_show_rate'],

  async figures(ctx) {
    const visits = sum(await visitCounts(ctx), (v) => v.visits);
    const people = (await visitors(ctx)).size;
    const { fill_rate, no_shows, no_show_rate, late_cancels, waitlisted } = outcome(await heldClasses(ctx));
    return [
      { metric: 'visits', value: visits },
      { metric: 'visitors', value: people },
      { metric: 'visits_per_visitor', value: ratio(visits, people) },
      { metric: 'fill_rate', value: fill_rate },
      { metric: 'no_shows', value: no_shows },
      { metric: 'no_show_rate', value: no_show_rate },
      { metric: 'late_cancels', value: late_cancels },
      { metric: 'waitlisted', value: waitlisted },
    ];
  },

  sections: {
    async over_time(ctx) {
      const at = bucketIndex(ctx.buckets);
      const visits = Map.groupBy(await visitCounts(ctx), (v) => at(v.day));
      const classes = Map.groupBy(await heldClasses(ctx), (c) => at(c.day));
      return {
        title: 'Visits over time',
        note: null,
        chart: { type: 'columns', y: ['visits'] },
        columns: [column('date', 'From', 'date'), metric('visits'), metric('classes_held'), metric('fill_rate'), metric('no_shows'), metric('late_cancels')],
        rows: ctx.buckets.map((b, i) => {
          const { classes_held, fill_rate, no_shows, late_cancels } = outcome(classes.get(i) ?? []);
          return { date: b.from, visits: sum(visits.get(i) ?? [], (v) => v.visits), classes_held, fill_rate, no_shows, late_cancels };
        }),
      };
    },

    async slots(ctx) {
      const slots = Map.groupBy(await heldClasses(ctx), (c) => `${c.weekday} ${c.time} ${c.name}`);
      const rows: Row[] = [...slots.values()]
        .map((classes) => ({ first: classes[0]!, totals: outcome(classes) }))
        .sort((a, b) => a.totals.fill_rate! - b.totals.fill_rate! || a.first.weekday - b.first.weekday || a.first.time.localeCompare(b.first.time) || a.first.name.localeCompare(b.first.name))
        .map(({ first, totals: { fill_rate, classes_held, booked, waitlisted, waitlist_missed } }) => ({
          slot: `${first.name}, ${WEEKDAYS[first.weekday - 1]} ${clock(first.time)}`,
          fill_rate,
          low: fill_rate! < LOW_FILL.rate && classes_held >= LOW_FILL.minClasses ? 'Low' : null,
          classes_held,
          average: booked / classes_held,
          waitlisted,
          waitlist_missed,
        }));
      return {
        title: 'Weekly classes, emptiest first',
        note: null,
        chart: { type: 'bars', y: ['fill_rate'] },
        columns: [
          column('slot', 'Class'),
          metric('fill_rate'),
          column('low', 'Mark', 'text', `Low: less than ${LOW_FILL.rate * 100}% full over at least ${LOW_FILL.minClasses} classes.`),
          metric('classes_held'),
          column('average', 'Booked per class', 'decimal'),
          metric('waitlisted'),
          metric('waitlist_missed'),
        ],
        rows,
      };
    },

    classes: fillBy('By class', 'Class', (c) => c.name),
    coaches: fillBy('By coach', 'Coach', (c) => c.coach ?? 'No coach set'),
    weekdays: fillBy('By weekday', 'Weekday', (c) => WEEKDAYS[c.weekday - 1]!, WEEKDAYS),
    hours: fillBy('By starting hour', 'Hour', (c) => HOURS[Number(c.time.slice(0, 2))]!, HOURS),

    async heatmap(ctx) {
      const counts = await visitCounts(ctx);
      const hours = counts.map((c) => c.hour);
      const rows: Row[] = [];
      for (let hour = Math.min(...hours); hour <= Math.max(...hours); hour++) {
        rows.push({ hour: HOURS[hour]!, ...Object.fromEntries(WEEKDAYS.map((day, i) => [day, sum(counts.filter((c) => c.hour === hour && c.weekday === i + 1), (c) => c.visits)])) });
      }
      return {
        title: 'When people check in',
        note: 'Visits by weekday and hour of the check-in.',
        chart: { type: 'grid' },
        columns: [column('hour', 'Hour'), ...WEEKDAYS.map((day) => column(day, day, 'count'))],
        rows,
      };
    },

    async frequency(ctx) {
      const visits = await visitors(ctx);
      const members = new Set((await loadStints(ctx)).filter(runsOn(ctx.range.to)).map((s) => s.personId));
      const weeks = (daysBetween(ctx.range.from, ctx.range.to) + 1) / 7;
      const groups: Array<[string, (perWeek: number) => boolean]> = [
        ['Not at all', (n) => n === 0],
        ['Less than once a week', (n) => n > 0 && n < 1],
        ['1 to 2 times a week', (n) => n >= 1 && n < 2],
        ['2 to 3 times a week', (n) => n >= 2 && n < 3],
        ['3 or more times a week', (n) => n >= 3],
      ];
      const rates = [...members].map((id) => (visits.get(id) ?? 0) / weeks);
      return {
        title: 'How often members come',
        note: 'Visits in the period divided by its weeks. Someone who joined during the period seems to come less often than they do.',
        chart: { type: 'bars', y: ['members'] },
        columns: [column('frequency', 'Visits'), column('members', 'Active members', 'count', METRICS.active_members.definition), column('share', 'Share', 'percent')],
        rows: members.size === 0 ? [] : groups.map(([frequency, fits]) => ({ frequency, members: rates.filter(fits).length, share: rates.filter(fits).length / members.size })),
      };
    },

    async methods(ctx) {
      const counts = await visitCounts(ctx);
      const problems = await query<{ method: string; warned: number; overridden: number }>(
        ctx.tx,
        sql`select c.method, (count(*) filter (where cardinality(c.problems) > 0))::int as warned, (count(*) filter (where c.override_reason is not null))::int as overridden
          from ${checkinsIn(ctx)} group by c.method`,
      );
      const total = sum(counts, (c) => c.visits);
      const labels: Record<string, string> = { app: 'Member app', kiosk: 'Kiosk', staff: 'Staff' };
      return {
        title: 'How people check in',
        note: null,
        chart: { type: 'bars', y: ['visits'] },
        columns: [
          column('method', 'Checked in by'),
          metric('visits'),
          column('share', 'Share', 'percent'),
          column('warned', 'With a warning', 'count', 'Let in although a waiver, a membership or a payment was missing.'),
          column('overridden', 'Refusal set aside', 'count', 'Refused by the check-in rules and let in by a staff member who gave a reason.'),
        ],
        rows: [...Map.groupBy(counts, (c) => c.method)]
          .map(([method, own]) => {
            const { warned, overridden } = problems.find((p) => p.method === method)!;
            return { method: labels[method] ?? method, visits: sum(own, (c) => c.visits), share: sum(own, (c) => c.visits) / total, warned, overridden };
          })
          .sort((a, b) => b.visits - a.visits),
      };
    },
  },
};
