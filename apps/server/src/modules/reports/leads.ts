import { sql } from 'drizzle-orm';
import { bucketIndex } from './range.js';
import { column, isoDay, metric, query, ratio, sum, within, type ReportContext, type ReportDefinition } from './report.js';

interface AddedLeads {
  day: string;
  source: string | null;
  added: number;
  contacted: number;
  trial: number;
  joined: number;
  lost: number;
}

/** Has joined since becoming a lead: someone put back to lead keeps the date they first joined. */
const JOINED = sql`coalesce(p.lead_converted_at >= p.lead_since, false)`;

/**
 * The leads added in the range and how far they have got by now. The stage
 * someone is in does not say it all: a lost lead may have come in for a trial
 * first, so the stages passed are read from the timeline.
 */
const added = (ctx: ReportContext): Promise<AddedLeads[]> =>
  ctx.once('added', () =>
    query<AddedLeads>(
      ctx.tx,
      sql`select day, source, count(*)::int as added, (count(*) filter (where joined or stage in ('contacted', 'trial_booked') or passed && '{contacted,trial_booked}'))::int as contacted,
          (count(*) filter (where stage = 'trial_booked' or 'trial_booked' = any(passed)))::int as trial, (count(*) filter (where joined))::int as joined,
          (count(*) filter (where status = 'lead' and stage = 'lost'))::int as lost
        from (
          select ${isoDay(sql`p.lead_since`, ctx.zone)} as day, nullif(trim(p.lead_source), '') as source, p.status, p.lead_stage as stage, ${JOINED} as joined,
            array(select a.data ->> 'to' from person_activities a where a.org_id = p.org_id and a.person_id = p.id and a.kind = 'stage' and a.created_at >= p.lead_since) as passed
          from people p where ${within(sql`p.lead_since`, ctx.range, ctx.zone)}
        ) l group by day, source order by source collate "C", day`,
    ),
  );

/** The leads who joined in the range, with the days it took them. Null for someone who has been put back to lead since. */
const joiners = (ctx: ReportContext): Promise<Array<{ day: string; days: number | null }>> =>
  ctx.once('joiners', () =>
    query(
      ctx.tx,
      sql`select ${isoDay(sql`p.lead_converted_at`, ctx.zone)} as day,
          case when ${JOINED} then (extract(epoch from p.lead_converted_at - p.lead_since) / 86400)::float8 end as days
        from people p where ${within(sql`p.lead_converted_at`, ctx.range, ctx.zone)}`,
    ),
  );

export function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = values.toSorted((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

function progress(leads: AddedLeads[]) {
  const [all, joined] = [sum(leads, (l) => l.added), sum(leads, (l) => l.joined)];
  return {
    new_leads: all,
    leads_contacted: sum(leads, (l) => l.contacted),
    leads_trial: sum(leads, (l) => l.trial),
    leads_joined: joined,
    lead_conversion: ratio(joined, all),
    leads_lost: sum(leads, (l) => l.lost),
  };
}

const daysTaken = async (ctx: ReportContext) => (await joiners(ctx)).flatMap((j) => j.days ?? []);

const WAITS: Array<[label: string, below: number]> = [
  ['Within a day', 1],
  ['1 to 7 days', 7],
  ['7 to 30 days', 30],
  ['30 to 90 days', 90],
  ['90 days or more', Infinity],
];

export const leadsReport: ReportDefinition = {
  headline: ['new_leads'],

  async figures(ctx) {
    const { new_leads, lead_conversion } = progress(await added(ctx));
    return [
      { metric: 'new_leads', value: new_leads },
      { metric: 'leads_won', value: (await joiners(ctx)).length },
      { metric: 'lead_conversion', value: lead_conversion },
      { metric: 'days_to_join', value: median(await daysTaken(ctx)) },
    ];
  },

  sections: {
    async over_time(ctx) {
      const at = bucketIndex(ctx.buckets);
      const leads = Map.groupBy(await added(ctx), (l) => at(l.day));
      const won = Map.groupBy(await joiners(ctx), (j) => at(j.day));
      return {
        title: 'Leads over time',
        note: null,
        chart: { type: 'columns', y: ['new_leads'] },
        columns: [column('date', 'From', 'date'), metric('new_leads'), metric('leads_won'), metric('lead_conversion')],
        rows: ctx.buckets.map((b, i) => {
          const { new_leads, lead_conversion } = progress(leads.get(i) ?? []);
          return { date: b.from, new_leads, leads_won: won.get(i)?.length ?? 0, lead_conversion };
        }),
      };
    },

    async sources(ctx) {
      // The form takes the source from the address of the page, where people write it as they like. "Google" goes before "google".
      const bySource = Map.groupBy(await added(ctx), (l) => l.source?.toLowerCase() ?? '');
      return {
        title: 'By source',
        note: null,
        chart: { type: 'bars', y: ['new_leads'] },
        columns: [
          column('source', 'Source'), metric('new_leads'), metric('leads_contacted'), metric('leads_trial'), metric('leads_joined'), metric('lead_conversion'), metric('leads_lost'),
        ],
        rows: [...bySource.values()]
          .map((leads) => ({ source: leads[0]!.source ?? 'Not known', ...progress(leads) }))
          .sort((a, b) => b.new_leads - a.new_leads || a.source.localeCompare(b.source)),
      };
    },

    async stages(ctx) {
      const p = progress(await added(ctx));
      const stages: Array<[string, number]> = [['Added', p.new_leads], ['Contacted', p.leads_contacted], ['Booked a trial', p.leads_trial], ['Joined', p.leads_joined]];
      return {
        title: 'How far leads get',
        note: 'Leads added in the period who have got at least this far by now. Someone can join without a trial, so more may have joined than booked one.',
        chart: { type: 'bars', y: ['leads'] },
        columns: [column('stage', 'Stage'), column('leads', 'Leads', 'count'), column('share', 'Share of all', 'percent')],
        rows: p.new_leads === 0 ? [] : stages.map(([stage, leads]) => ({ stage, leads, share: leads / p.new_leads })),
      };
    },

    async waits(ctx) {
      const days = await daysTaken(ctx);
      return {
        title: 'How long leads take to join',
        note: 'Leads who joined in the period, by the time since they were added.',
        chart: { type: 'bars', y: ['leads'] },
        columns: [column('wait', 'Time'), column('leads', 'Leads', 'count'), column('share', 'Share', 'percent')],
        rows: days.length === 0
          ? []
          : WAITS.map(([wait, below], i) => {
              const leads = days.filter((d) => d < below && d >= (WAITS[i - 1]?.[1] ?? 0)).length;
              return { wait, leads, share: leads / days.length };
            }),
      };
    },
  },
};
