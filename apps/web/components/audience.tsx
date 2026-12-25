'use client';

import { useMemo } from 'react';
import { api, type AudienceFilter, type Broadcast, type Person, type Plan } from '@/lib/api';
import { useLoad } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { Checkbox, ErrorNote } from '@/app/ui';
import { statusLabels } from './people';

/** Who a broadcast goes to and who an automation takes in: the choices both share. */
export type PeopleConditions = { personStatus: Person['status'][]; planIds: string[] };

const groupLabels: Record<Person['status'], string> = { lead: 'Leads', active: 'Active members', inactive: 'Inactive people' };
export const STATUSES = Object.keys(statusLabels) as Person['status'][];

export const usePlans = () => {
  const { orgId } = useStaff();
  return useLoad<Plan[]>(() => api.GET('/v1/orgs/{orgId}/plans', { params: { path: { orgId } } }), [orgId]);
};

/** The conditions as the API takes them, where an empty list is left out. */
export const conditionsBody = ({ personStatus, planIds }: PeopleConditions) => ({
  ...(personStatus.length ? { personStatus } : {}),
  ...(planIds.length ? { planIds } : {}),
});

function toggle<T>(list: T[], item: T, on: boolean): T[] {
  return on ? [...list, item] : list.filter((x) => x !== item);
}

export function ConditionFields({ value, onChange, planHint }: { value: PeopleConditions; onChange: (value: PeopleConditions) => void; planHint: string }) {
  const plans = usePlans();
  // A plan no longer for sale still has members, so it stays on offer, after the others.
  const listed = useMemo(() => [...(plans.data ?? [])].sort((a, b) => Number(b.active) - Number(a.active)), [plans.data]);
  return (
    <>
      <fieldset>
        <legend className="text-sm font-medium">Status</legend>
        <p className="text-xs text-muted">None ticked means any.</p>
        <div className="mt-2 flex flex-wrap gap-x-6 gap-y-2">
          {STATUSES.map((status) => (
            <Checkbox
              key={status}
              label={groupLabels[status]}
              checked={value.personStatus.includes(status)}
              onChange={(event) => onChange({ ...value, personStatus: toggle(value.personStatus, status, event.target.checked) })}
            />
          ))}
        </div>
      </fieldset>
      <ErrorNote>{plans.error}</ErrorNote>
      {listed.length > 0 && (
        <fieldset>
          <legend className="text-sm font-medium">Plans</legend>
          <p className="text-xs text-muted">{planHint} None ticked means any, or no plan at all.</p>
          <div className="mt-2 grid max-h-56 gap-2 overflow-y-auto sm:grid-cols-2">
            {listed.map((plan) => (
              <Checkbox
                key={plan.id}
                label={plan.name}
                hint={plan.active ? undefined : 'No longer for sale'}
                checked={value.planIds.includes(plan.id)}
                onChange={(event) => onChange({ ...value, planIds: toggle(value.planIds, plan.id, event.target.checked) })}
              />
            ))}
          </div>
        </fieldset>
      )}
    </>
  );
}

const days = (n: number) => (n === 1 ? '1 day' : `${n} days`);

/** A filter in words, one phrase per condition. */
export function filterWords(filter: AudienceFilter, plans: Plan[] | undefined): string {
  const parts: string[] = [];
  parts.push(filter.personStatus?.length ? filter.personStatus.map((s, i) => (i ? groupLabels[s].toLowerCase() : groupLabels[s])).join(' or ') : 'Everyone');
  if (filter.planIds?.length) {
    const names = filter.planIds.map((id) => plans?.find((p) => p.id === id)?.name ?? (plans ? 'a deleted plan' : '…'));
    parts.push(`on ${names.join(' or ')}`);
  }
  if (filter.noCheckinDays) parts.push(`not checked in for ${days(filter.noCheckinDays)}`);
  if (filter.checkedInWithinDays) parts.push(`checked in within ${days(filter.checkedInWithinDays)}`);
  return parts.join(', ');
}

export const people = (n: number) => (n === 1 ? '1 person' : `${n.toLocaleString()} people`);

/** What became of a broadcast's or an automation's messages, in one line. */
export function countWords({ pending, sent, delivered, failed, skipped, canceled }: Broadcast['counts']): string {
  const parts = [
    sent > 0 && `${sent} sent${delivered > 0 ? ` (${delivered} delivered)` : ''}`,
    pending > 0 && `${pending} waiting`,
    failed > 0 && `${failed} failed`,
    skipped > 0 && `${skipped} not sent`,
    canceled > 0 && `${canceled} canceled`,
  ].filter(Boolean);
  return parts.length ? parts.join(', ') : 'No messages yet';
}

export function Counts({ counts }: { counts: Broadcast['counts'] }) {
  const items: Array<[string, number]> = [
    ['Waiting', counts.pending],
    ['Sent', counts.sent],
    ['Delivered', counts.delivered],
    ['Failed', counts.failed],
    ['Not sent', counts.skipped],
    ['Canceled', counts.canceled],
  ];
  return (
    <dl aria-label="Message counts" className="grid grid-cols-3 gap-3 sm:grid-cols-6">
      {items.map(([term, value]) => (
        <div key={term} className="rounded-control border border-border px-3 py-2">
          <dt className="text-xs text-muted">{term}</dt>
          <dd className="text-xl font-semibold tabular-nums">{value.toLocaleString()}</dd>
        </div>
      ))}
    </dl>
  );
}

/** How many were not sent and why. */
export function Reasons({ reasons }: { reasons: Array<{ reason: string; count: number }> }) {
  return (
    <ul className="space-y-1 text-sm">
      {reasons.map(({ reason, count }) => (
        <li key={reason} className="flex gap-2">
          <span className="min-w-6 text-right font-medium tabular-nums">{count.toLocaleString()}</span>
          <span className="text-muted">{reason || 'No reason given'}</span>
        </li>
      ))}
    </ul>
  );
}
