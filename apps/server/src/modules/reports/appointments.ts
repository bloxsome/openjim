import { sql } from 'drizzle-orm';
import { bucketIndex } from './range.js';
import { atLocations, column, metric, query, ratio, sum, type ReportContext, type ReportDefinition } from './report.js';

interface BookedPlaces {
  day: string;
  typeId: string;
  type: string;
  coachId: string;
  coach: string;
  completed: number;
  late: number;
  missed: number;
  unmarked: number;
}

/** Places in appointments that are over. One whose first payment has no outcome yet was never booked as far as anyone knows. */
const places = (ctx: ReportContext): Promise<BookedPlaces[]> =>
  ctx.once('places', () =>
    query<BookedPlaces>(
      ctx.tx,
      sql`select to_char(a.starts_at at time zone l.timezone, 'YYYY-MM-DD') as day, t.id as "typeId", t.name as type, a.coach_user_id as "coachId", k.name as coach,
          (count(*) filter (where b.status = 'completed'))::int as completed, (count(*) filter (where b.status = 'canceled'))::int as late,
          (count(*) filter (where b.status = 'no_show'))::int as missed, (count(*) filter (where b.status = 'booked'))::int as unmarked
        from appointments a join appointment_bookings b on b.appointment_id = a.id join locations l on l.id = a.location_id join appointment_types t on t.id = a.type_id
        join coach_profiles k on k.org_id = a.org_id and k.user_id = a.coach_user_id
        where ${atLocations(ctx, sql`a.starts_at`, sql`a.location_id`)} and a.ends_at <= ${ctx.now.toISOString()}::timestamptz
          and not b.awaiting_payment and (b.status <> 'canceled' or b.late)
        group by 1, 2, 3, 4, 5`,
    ),
  );

function outcome(rows: BookedPlaces[]) {
  const [completed, late, missed, unmarked] = [sum(rows, (r) => r.completed), sum(rows, (r) => r.late), sum(rows, (r) => r.missed), sum(rows, (r) => r.unmarked)];
  return {
    appointments_booked: completed + late + missed + unmarked,
    appointments_completed: completed,
    appointments_late: late,
    appointments_missed: missed,
    appointments_missed_rate: ratio(missed, completed + missed),
    appointments_unmarked: unmarked,
  };
}

const OUTCOME = [
  metric('appointments_booked'), metric('appointments_completed'), metric('appointments_late'), metric('appointments_missed'), metric('appointments_missed_rate'), metric('appointments_unmarked'),
];

const ranked = (rows: BookedPlaces[], id: (r: BookedPlaces) => string, name: (r: BookedPlaces) => string) =>
  [...Map.groupBy(rows, id).values()]
    .map((own) => ({ name: name(own[0]!), ...outcome(own) }))
    .sort((a, b) => b.appointments_booked - a.appointments_booked || a.name.localeCompare(b.name));

export const appointmentsReport: ReportDefinition = {
  headline: [],

  async figures(ctx) {
    const o = outcome(await places(ctx));
    return OUTCOME.map(({ key }) => ({ metric: key as keyof typeof o, value: o[key as keyof typeof o] }));
  },

  sections: {
    async over_time(ctx) {
      const at = bucketIndex(ctx.buckets);
      const own = Map.groupBy(await places(ctx), (r) => at(r.day));
      return {
        title: 'Appointments over time',
        note: null,
        chart: { type: 'columns', y: ['appointments_booked'] },
        columns: [column('date', 'From', 'date'), ...OUTCOME],
        rows: ctx.buckets.map((b, i) => ({ date: b.from, ...outcome(own.get(i) ?? []) })),
      };
    },

    async types(ctx) {
      return {
        title: 'By type',
        note: null,
        chart: { type: 'bars', y: ['appointments_booked'] },
        columns: [column('name', 'Type'), ...OUTCOME],
        rows: ranked(await places(ctx), (r) => r.typeId, (r) => r.type),
      };
    },

    async coaches(ctx) {
      return {
        title: 'By coach',
        note: null,
        chart: { type: 'bars', y: ['appointments_booked'] },
        columns: [column('name', 'Coach'), ...OUTCOME],
        rows: ranked(await places(ctx), (r) => r.coachId, (r) => r.coach),
      };
    },
  },
};
