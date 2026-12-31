import { AT_RISK, CANCEL_REASONS, METRICS } from '@openjim/contracts';
import { sql } from 'drizzle-orm';
import { addDays, daysBetween } from '../../lib/time.js';
import { loadHolds, loadPlanChanges, loadSpans, loadStints, runsOn, type Stint } from './memberships.js';
import { addMonths, bucketIndex, monthEnd } from './range.js';
import { column, isoDay, metric, query, ratio, today, type ReportContext, type ReportDefinition, type Row } from './report.js';

const DAYS_PER_MONTH = 365.25 / 12;
const COHORT_MONTHS = 12;

const inRange = (day: string | null, { from, to }: { from: string; to: string }): boolean => day !== null && day >= from && day <= to;

function movement(stints: Stint[], range: { from: string; to: string }) {
  const began = stints.filter((s) => inRange(s.start, range));
  const before = stints.filter(runsOn(addDays(range.from, -1)));
  const after = new Set(stints.filter(runsOn(range.to)).map((s) => s.personId));
  return {
    active_members: after.size,
    joined: began.filter((s) => s.first).length,
    returned: began.filter((s) => !s.first).length,
    left: stints.filter((s) => inRange(s.end, range)).length,
    churn: ratio(before.filter((s) => !after.has(s.personId)).length, before.length),
  };
}

function averageTenure(stints: Stint[], day: string): number | null {
  const active = new Set(stints.filter(runsOn(day)).map((s) => s.personId));
  let days = 0;
  for (const s of stints) {
    if (active.has(s.personId) && s.start <= day) days += daysBetween(s.start, s.end !== null && s.end <= day ? s.end : addDays(day, 1));
  }
  return ratio(days / DAYS_PER_MONTH, active.size);
}

/** Members with nothing running on a day but memberships on hold. */
async function onHold(ctx: ReportContext, day: string): Promise<Set<string>> {
  const holds = await loadHolds(ctx);
  const running = (await loadSpans(ctx)).filter(runsOn(day));
  const free = new Set(running.filter((s) => !holds.get(s.subscriptionId)?.some(runsOn(day))).map((s) => s.personId));
  return new Set(running.map((s) => s.personId).filter((id) => !free.has(id)));
}

interface AtRisk {
  personId: string;
  name: string;
  usual: number;
  recent: number;
  lastVisit: string;
  ends: string | null;
}

/** Fewer than half the usual visits per day, compared across windows of different length. */
const atRisk = (ctx: ReportContext): Promise<AtRisk[]> =>
  ctx.shared('at-risk', async () => {
    const day = today(ctx);
    const recentFrom = addDays(day, 1 - AT_RISK.recentDays);
    const usualFrom = addDays(recentFrom, -AT_RISK.usualDays);
    const members = new Set((await loadStints(ctx)).filter(runsOn(day)).map((s) => s.personId));
    const visit = sql`(c.checked_in_at at time zone ${ctx.zone})::date`;
    const rows = await query<AtRisk>(
      ctx.tx,
      sql`select v.person_id as "personId", p.first_name || ' ' || p.last_name as name, v.usual, v.recent, v."lastVisit",
          (select ${isoDay(sql`max(s.current_period_end)`, ctx.zone)} from subscriptions s
            where s.person_id = v.person_id and s.status in ('active', 'past_due')
            having bool_and(s.cancel_at_period_end)) as ends
        from (
          select c.person_id, to_char(max(${visit}), 'YYYY-MM-DD') as "lastVisit",
            (count(*) filter (where ${visit} < ${recentFrom}::date))::int as usual,
            (count(*) filter (where ${visit} >= ${recentFrom}::date))::int as recent
          from checkins c
          where c.checked_in_at >= ${`${addDays(usualFrom, -1)}T00:00:00Z`}::timestamptz and ${visit} >= ${usualFrom}::date
          group by c.person_id
        ) v join people p on p.id = v.person_id
        where v.usual >= ${AT_RISK.usualVisits} and v.recent * 2 * ${AT_RISK.usualDays} < v.usual * ${AT_RISK.recentDays}
        order by v.recent::numeric / v.usual, v.usual desc, p.last_name, p.first_name, v.person_id`,
    );
    // Someone just back from a hold has stayed away for a reason, too.
    const paused = new Set<string>();
    for (let i = 0; i < AT_RISK.recentDays; i++) for (const id of await onHold(ctx, addDays(recentFrom, i))) paused.add(id);
    return rows.filter((r) => members.has(r.personId) && !paused.has(r.personId));
  });

const leaversIn = async (ctx: ReportContext): Promise<Stint[]> => (await loadStints(ctx)).filter((s) => inRange(s.end, ctx.range));

const reasonOf = ({ last }: Stint): string =>
  last.paymentFailed ? 'Payment failed and was not recovered' : last.cancelReason ? CANCEL_REASONS[last.cancelReason] : 'No reason given';

export const membershipReport: ReportDefinition = {
  headline: ['active_members', 'joined', 'left', 'churn'],

  async figures(ctx, wants) {
    const stints = await loadStints(ctx);
    const { active_members, joined, returned, left, churn } = movement(stints, ctx.range);
    return [
      { metric: 'active_members', value: active_members },
      { metric: 'on_hold', value: wants('on_hold') ? (await onHold(ctx, ctx.range.to)).size : null },
      { metric: 'joined', value: joined },
      { metric: 'returned', value: returned },
      { metric: 'left', value: left },
      { metric: 'churn', value: churn },
      { metric: 'tenure', value: averageTenure(stints, ctx.range.to) },
      { metric: 'at_risk', value: wants('at_risk') ? (await atRisk(ctx)).length : null, now: true },
    ];
  },

  sections: {
    async members(ctx) {
      const stints = await loadStints(ctx);
      return {
        title: 'Active members over time',
        note: null,
        chart: { type: 'line', y: ['active_members'] },
        columns: [column('date', 'From', 'date'), metric('active_members'), metric('churn')],
        rows: ctx.buckets.map((bucket) => {
          const { active_members, churn } = movement(stints, bucket);
          return { date: bucket.from, active_members, churn };
        }),
      };
    },

    async movement(ctx) {
      const stints = await loadStints(ctx);
      const at = bucketIndex(ctx.buckets);
      const rows = ctx.buckets.map((b) => ({ date: b.from, joined: 0, returned: 0, left: 0 }));
      for (const s of stints) {
        const began = rows[at(s.start)];
        if (began) began[s.first ? 'joined' : 'returned'] += 1;
        const ended = s.end === null ? undefined : rows[at(s.end)];
        if (ended) ended.left += 1;
      }
      return {
        title: 'Joined and left',
        note: 'Members at the start, plus joined and returned, minus left, are the members at the end.',
        chart: { type: 'stacked', y: ['joined', 'returned'], down: ['left'] },
        columns: [column('date', 'From', 'date'), metric('joined'), metric('returned'), metric('left')],
        rows,
      };
    },

    async reasons(ctx) {
      const counts = new Map<string, number>();
      for (const leaver of await leaversIn(ctx)) counts.set(reasonOf(leaver), (counts.get(reasonOf(leaver)) ?? 0) + 1);
      return {
        title: 'Why members left',
        note: 'The reason chosen when the membership was canceled.',
        chart: { type: 'bars', y: ['left'] },
        columns: [column('reason', 'Reason'), metric('left')],
        rows: [...counts].map(([reason, left]) => ({ reason, left })).sort((a, b) => b.left - a.left || a.reason.localeCompare(b.reason)),
      };
    },

    async plans(ctx) {
      const running = (await loadSpans(ctx)).filter(runsOn(ctx.range.to));
      const changes = await loadPlanChanges(ctx);
      const plans = new Map<string, { plan: string; people: Set<string> }>();
      for (const s of running) {
        // The first switch after that day says which plan it left.
        const later = changes.get(s.subscriptionId)?.find((c) => c.day > ctx.range.to);
        const [planId, plan] = later ? [later.fromPlanId, later.fromPlan] : [s.planId, s.plan];
        if (!plans.has(planId)) plans.set(planId, { plan, people: new Set() });
        plans.get(planId)!.people.add(s.personId);
      }
      return {
        title: 'Active members by plan',
        note: 'On the last day of the period. Someone with two plans is in both rows.',
        chart: { type: 'bars', y: ['active_members'] },
        columns: [column('plan', 'Plan'), metric('active_members')],
        rows: [...plans.values()].map((p) => ({ plan: p.plan, active_members: p.people.size })).sort((a, b) => b.active_members - a.active_members || a.plan.localeCompare(b.plan)),
      };
    },

    async cohorts(ctx) {
      const stints = await loadStints(ctx);
      const byPerson = Map.groupBy(stints, (s) => s.personId);
      const day = today(ctx);
      const lastMonth = `${ctx.range.to.slice(0, 7)}-01`;
      const rows: Row[] = [];
      for (let back = COHORT_MONTHS; back >= 0; back--) {
        const month = addMonths(lastMonth, -back);
        const joined = stints.filter((s) => s.first && s.start.slice(0, 7) === month.slice(0, 7));
        if (!joined.length) continue;
        const row: Row = { month: month.slice(0, 7), joined: joined.length };
        for (let n = 1; n <= COHORT_MONTHS; n++) {
          const end = monthEnd(addMonths(month, n));
          // A month that is not over has no result yet.
          row[`m${n}`] = end < day ? joined.filter((s) => byPerson.get(s.personId)!.some(runsOn(end))).length / joined.length : null;
        }
        rows.push(row);
      }
      return {
        title: 'Retention by month of joining',
        note: 'The thirteen months up to the end of the period.',
        chart: { type: 'grid' },
        columns: [
          column('month', 'Joined in'),
          metric('joined'),
          ...Array.from({ length: COHORT_MONTHS }, (_, i) => ({ ...metric('retention', `m${i + 1}`), label: i === 0 ? 'After 1 month' : `${i + 1}` })),
        ],
        rows,
      };
    },

    async at_risk(ctx) {
      if (!ctx.can('people.read')) return;
      return {
        title: 'At risk of leaving',
        note: `Usual visits are those in the ${AT_RISK.usualDays / 7} weeks before the last ${AT_RISK.recentDays / 7}.`,
        chart: null,
        columns: [
          column('name', 'Member'),
          column('usual_per_week', 'Usual visits per week', 'decimal', METRICS.at_risk.definition),
          column('recent_per_week', 'Lately per week', 'decimal'),
          column('last_visit', 'Last visit', 'date'),
          column('ends', 'Already canceled, ends', 'date'),
        ],
        rows: (await atRisk(ctx)).map((r) => ({
          personId: r.personId,
          name: r.name,
          usual_per_week: r.usual / (AT_RISK.usualDays / 7),
          recent_per_week: r.recent / (AT_RISK.recentDays / 7),
          last_visit: r.lastVisit,
          ends: r.ends,
        })),
      };
    },

    async leavers(ctx) {
      if (!ctx.can('people.read')) return;
      const leavers = await leaversIn(ctx);
      const ids = [...new Set(leavers.map((s) => s.personId))];
      const names = new Map(
        ids.length
          ? (await query<{ id: string; name: string }>(ctx.tx, sql`select id, first_name || ' ' || last_name as name from people where id = any(${sql.param(ids)}::uuid[])`)).map((p) => [p.id, p.name])
          : [],
      );
      const active = new Set((await loadStints(ctx)).filter(runsOn(today(ctx))).map((s) => s.personId));
      return {
        title: 'Members who left',
        note: null,
        chart: null,
        columns: [column('name', 'Member'), column('left_on', 'Left on', 'date'), column('plan', 'Last plan'), column('reason', 'Reason'), column('months', 'Months as a member', 'decimal'), column('back', 'Member again now')],
        rows: leavers
          .sort((a, b) => b.end!.localeCompare(a.end!) || a.personId.localeCompare(b.personId))
          .map((s) => ({
            personId: s.personId,
            name: names.get(s.personId) ?? '',
            left_on: s.end,
            plan: s.last.plan,
            reason: reasonOf(s),
            months: daysBetween(s.start, s.end!) / DAYS_PER_MONTH,
            back: active.has(s.personId) ? 'Yes' : 'No',
          })),
      };
    },
  },
};
