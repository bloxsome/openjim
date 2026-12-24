import { workBetween, type Work } from '../coaching/pay.js';
import { bucketIndex } from './range.js';
import { column, currenciesOf, CURRENCY, metric, sum, type Figure, type ReportContext, type ReportDefinition } from './report.js';

const work = (ctx: ReportContext): Promise<Work[]> => ctx.once('work', () => workBetween(ctx.tx, ctx.orgId, { startsOn: ctx.range.from, endsOn: ctx.range.to }, ctx.now));

function totals(rows: Work[]) {
  const coached = rows.filter((w) => w.role !== 'correction');
  const appointments = coached.filter((w) => w.role === 'appointment').length;
  return {
    coach_hours: sum(rows, (w) => w.minutes) / 60,
    coached_classes: coached.length - appointments,
    coached_appointments: appointments,
    coached_people: sum(coached, (w) => w.attended),
    coach_pay: sum(rows, (w) => w.amount ?? 0),
    coached_unrated: coached.filter((w) => w.amount === null).length,
  };
}

const TOTALS = [
  metric('coach_hours'), metric('coached_classes'), metric('coached_appointments'), metric('coached_people'), metric('coach_pay'), metric('coached_unrated'),
];

export const coachesReport: ReportDefinition = {
  headline: [],

  async figures(ctx) {
    const rows = await work(ctx);
    const { coach_hours, coached_classes, coached_appointments, coached_unrated } = totals(rows);
    return [
      { metric: 'coach_hours', value: coach_hours },
      { metric: 'coached_classes', value: coached_classes },
      { metric: 'coached_appointments', value: coached_appointments },
      ...currenciesOf(rows).map((currency): Figure => ({ metric: 'coach_pay', currency, value: totals(rows.filter((w) => w.currency === currency)).coach_pay })),
      { metric: 'coached_unrated', value: coached_unrated },
    ];
  },

  sections: {
    async over_time(ctx) {
      const at = bucketIndex(ctx.buckets);
      const rows = await work(ctx);
      return {
        title: 'Hours and pay over time',
        note: null,
        chart: { type: 'columns', y: ['coach_hours'] },
        columns: [column('date', 'From', 'date'), CURRENCY, ...TOTALS],
        rows: currenciesOf(rows).flatMap((currency) => {
          const own = Map.groupBy(rows.filter((w) => w.currency === currency), (w) => at(w.day));
          return ctx.buckets.map((b, i) => ({ date: b.from, currency, ...totals(own.get(i) ?? []) }));
        }),
      };
    },

    async coaches(ctx) {
      const rows = await work(ctx);
      return {
        title: 'By coach',
        note: 'For the amounts to pay out, use the pay periods under Coaches.',
        chart: { type: 'bars', y: ['coach_hours'] },
        columns: [column('coach', 'Coach'), CURRENCY, ...TOTALS],
        rows: currenciesOf(rows).flatMap((currency) =>
          [...Map.groupBy(rows.filter((w) => w.currency === currency), (w) => w.userId).values()]
            // A closed period keeps the name of its time: the latest one goes for all.
            .map((own) => ({ coach: own.reduce((a, b) => (b.day > a.day ? b : a)).coachName, currency, ...totals(own) }))
            .sort((a, b) => b.coach_hours - a.coach_hours || a.coach.localeCompare(b.coach)),
        ),
      };
    },
  },
};
