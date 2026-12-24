import { sql } from 'drizzle-orm';
import { bucketIndex } from './range.js';
import { column, metric, query, ratio, sum, atLocations, type ReportContext, type ReportDefinition } from './report.js';

interface WorkoutDay {
  day: string;
  visits: number;
  logged: number;
}

/** A published workout that has something to log, on one of the range's days. */
const scoredWorkouts = ({ range, now }: ReportContext) => sql`
  select w.id, w.date, w.title from workouts w
  where w.date between ${range.from}::date and ${range.to}::date and w.status = 'published' and w.publish_at <= ${now.toISOString()}::timestamptz
    and exists (select 1 from workout_parts p where p.org_id = w.org_id and p.workout_id = w.id and p.scoring <> 'none')`;

/** Each person in class on a day with a workout, once a day, and whether they logged it. */
const attendees = (ctx: ReportContext) => sql`
  with scored as materialized (${scoredWorkouts(ctx)}), logged as materialized (
    select distinct r.person_id, w.date from results r join workout_parts p on p.id = r.part_id join scored w on w.id = p.workout_id
  ), came as (
    select distinct c.person_id, (c.checked_in_at at time zone l.timezone)::date as date
    from checkins c left join locations l on l.id = c.location_id
    where c.session_id is not null and ${atLocations(ctx, sql`c.checked_in_at`, sql`c.location_id`)}
  )
  select came.person_id, came.date, logged.person_id is not null as logged
  from came left join logged on logged.person_id = came.person_id and logged.date = came.date
  where came.date in (select date from scored)`;

interface Logging {
  days: WorkoutDay[];
  /** People who came, and those of them who logged at least once. */
  came: number;
  logged: number;
}

const logging = (ctx: ReportContext): Promise<Logging> =>
  ctx.once('logging', async () => {
    const rows = await query<WorkoutDay & { day: string | null }>(
      ctx.tx,
      sql`select to_char(date, 'YYYY-MM-DD') as day, count(*)::int as visits, (count(*) filter (where logged))::int as logged
        from (${attendees(ctx)}) a group by grouping sets ((date), (person_id))`,
    );
    const people = rows.filter((r) => r.day === null);
    return { days: rows.filter((r) => r.day !== null), came: people.length, logged: people.filter((p) => p.logged > 0).length };
  });

export const workoutsReport: ReportDefinition = {
  headline: ['logging_rate'],

  async figures(ctx) {
    const { days, came, logged: loggers } = await logging(ctx);
    const visits = sum(days, (d) => d.visits);
    const logged = sum(days, (d) => d.logged);
    return [
      { metric: 'workout_visits', value: visits },
      { metric: 'workouts_logged', value: logged },
      { metric: 'logging_rate', value: ratio(logged, visits) },
      { metric: 'participation', value: ratio(loggers, came) },
    ];
  },

  sections: {
    async over_time(ctx) {
      const at = bucketIndex(ctx.buckets);
      const days = Map.groupBy((await logging(ctx)).days, (d) => at(d.day));
      return {
        title: 'Logging over time',
        note: null,
        chart: { type: 'line', y: ['logging_rate'] },
        columns: [column('date', 'From', 'date'), metric('workout_visits'), metric('workouts_logged'), metric('logging_rate')],
        rows: ctx.buckets.map((b, i) => {
          const own = days.get(i) ?? [];
          const visits = sum(own, (d) => d.visits);
          const logged = sum(own, (d) => d.logged);
          return { date: b.from, workout_visits: visits, workouts_logged: logged, logging_rate: ratio(logged, visits) };
        }),
      };
    },

    async workouts(ctx) {
      return {
        title: 'Most logged workouts',
        note: 'The 50 with the most people, whether or not they were checked in to a class that day.',
        chart: null,
        columns: [column('title', 'Workout'), column('date', 'Day', 'date'), column('people', 'People who logged', 'count')],
        rows: await query(
          ctx.tx,
          sql`with scored as (${scoredWorkouts(ctx)})
            select w.title, to_char(w.date, 'YYYY-MM-DD') as date, count(distinct r.person_id)::int as people
            from scored w join workout_parts p on p.workout_id = w.id join results r on r.part_id = p.id
            group by w.id, w.title, w.date order by people desc, w.date desc, w.id limit 50`,
        ),
      };
    },
  },
};
