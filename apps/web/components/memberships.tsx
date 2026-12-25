'use client';

import Link from 'next/link';
import { useState } from 'react';
import { api, failure, type BillingSettings, type FirstCharge, type Hold, type Plan, type Subscription } from '@/lib/api';
import { formatDate, formatMoney, todayIn, wholeNumber } from '@/lib/format';
import { useLoad } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { Card, ErrorNote, Field, Form, Loading, LoadError, Select } from '@/app/ui';
import { isOneOf } from './options';

export const plusDays = (day: string, n: number): string => new Date(Date.parse(day) + n * 86_400_000).toISOString().slice(0, 10);
export const every = (unit: string, count: number) => (count === 1 ? unit : `${count} ${unit}s`);

// What a membership does next ------------------------------------------------------

const holdDates = (hold: Hold, zone: string) =>
  hold.endsAt ? `from ${formatDate(hold.startsAt, zone)} until ${formatDate(hold.endsAt, zone)}` : `from ${formatDate(hold.startsAt, zone)} until it is ended`;

/** Members are not told which of the staff it was. */
export const changedBy = (change: { byMember: boolean; byName: string | null }) => change.byName ?? (change.byMember ? 'the member' : 'the gym');

/** When a membership renews, ends or expires, and what a hold, a later first day or a change of plan does to that. */
export function membershipOutlook(sub: Subscription): string[] {
  const { hold, timezone } = sub;
  const day = (iso: string) => formatDate(iso, timezone);
  if (sub.endedAt) return [`Ended ${day(sub.endedAt)}`];
  const lines: string[] = [];
  if (new Date(sub.startedAt) > new Date()) lines.push(`Starts ${day(sub.startedAt)}`);
  if (hold) lines.push(hold.status === 'requested' ? `Hold asked for, ${holdDates(hold, timezone)}` : `On hold ${holdDates(hold, timezone)}`);
  const open = hold && hold.status !== 'requested' && !hold.endsAt;
  if (sub.nextPlan) lines.push(`Changes to ${sub.nextPlan.name} when it renews, planned by ${changedBy(sub.nextPlan)}`);
  if (open && !sub.cancelAtPeriodEnd) lines.push('Paid days that are left are added when the hold ends');
  else if (sub.currentPeriodEnd) {
    const verb = sub.kind !== 'recurring' ? 'Expires' : sub.cancelAtPeriodEnd ? 'Ends' : 'Renews';
    lines.push(`${verb} ${day(sub.currentPeriodEnd)}${sub.renewalAmount === null ? '' : ` for ${formatMoney(sub.renewalAmount, sub.currency)}`}`);
  } else lines.push('No expiry');
  return lines;
}

// The first charge ------------------------------------------------------------------

/** What a plan charges now, for the first day that is chosen. */
export function useFirstCharge(orgId: string, plan: Plan, startsOn: string, member: boolean) {
  const query = plan.kind === 'recurring' && startsOn ? { startsOn } : {};
  const params = { path: { orgId, planId: plan.id }, query };
  return useLoad<FirstCharge>(
    () => (member ? api.GET('/v1/my/orgs/{orgId}/plans/{planId}/first-charge', { params }) : api.GET('/v1/orgs/{orgId}/plans/{planId}/first-charge', { params })),
    [orgId, plan.id, plan.kind, startsOn, member],
  );
}

export function StartDay({ plan, charge, value, onChange }: { plan: Plan; charge: ReturnType<typeof useFirstCharge>; value: string; onChange: (day: string) => void }) {
  if (plan.kind !== 'recurring') return null;
  const first = charge.data;
  const today = todayIn(first?.timezone);
  return (
    <div className="space-y-2">
      <Field label="First day" type="date" min={today} max={plusDays(today, 365)} value={value || today} onChange={(event) => onChange(event.target.value)} />
      <ErrorNote>{charge.error}</ErrorNote>
      {first && (
        <p className="text-sm text-muted" data-testid="first-charge">
          {first.days !== null && first.days < first.ofDays!
            ? `${formatMoney(first.amount, first.currency)} covers ${first.days} days, until ${formatDate(first.periodEnd!, first.timezone)}. `
            : `Paid for until ${formatDate(first.periodEnd!, first.timezone)}. `}
          From then on it renews for {formatMoney(first.renewalAmount!, first.currency)} every {every(plan.intervalUnit!, plan.intervalCount!)}.
        </p>
      )}
    </div>
  );
}

// The gym's rules -----------------------------------------------------------------------

export function BillingSettingsCard() {
  const { orgId, can } = useStaff();
  const manage = can('org.update');
  const settings = useLoad<BillingSettings>(manage ? () => api.GET('/v1/orgs/{orgId}/billing-settings', { params: { path: { orgId } } }) : null, [orgId, manage]);
  if (!manage) return null;
  return (
    <Card title="Memberships">
      <LoadError error={settings.error} onRetry={settings.reload} />
      {!settings.data && !settings.error && <Loading />}
      {settings.data && <BillingSettingsForm settings={settings.data} onSaved={settings.set} />}
    </Card>
  );
}

function BillingSettingsForm({ settings, onSaved }: { settings: BillingSettings; onSaved: (settings: BillingSettings) => void }) {
  const { orgId } = useStaff();
  const [saved, setSaved] = useState(false);
  const [holds, setHolds] = useState(settings.memberHolds);
  const [changes, setChanges] = useState(settings.memberPlanChanges);
  const plans = useLoad<Plan[]>(() => api.GET('/v1/orgs/{orgId}/plans', { params: { path: { orgId } } }), [orgId]);
  const open = plans.data?.filter((p) => p.active && p.membersMayChoose);
  return (
    <Form
      submit="Save membership rules"
      onSubmit={async (form) => {
        setSaved(false);
        const day = String(form.get('billingDay'));
        const result = await api.PATCH('/v1/orgs/{orgId}/billing-settings', {
          params: { path: { orgId } },
          body: {
            billingDay: day ? Number(day) : null,
            memberHolds: holds,
            memberPlanChanges: changes,
            memberHoldMaxDays: wholeNumber(form, 'memberHoldMaxDays') ?? settings.memberHoldMaxDays,
            memberHoldsPerYear: wholeNumber(form, 'memberHoldsPerYear') ?? settings.memberHoldsPerYear,
          },
        });
        const message = failure(result, 'Could not save the rules');
        if (message) return message;
        onSaved(result.data!);
        setSaved(true);
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Select
          label="Monthly plans renew"
          name="billingDay"
          defaultValue={settings.billingDay ?? ''}
          hint="Applies to memberships sold from now on. With one day for everyone, the days before it are charged in proportion."
        >
          <option value="">On the day each was sold</option>
          {Array.from({ length: 28 }, (_, i) => i + 1).map((day) => (
            <option key={day} value={day}>
              On day {day} of the month
            </option>
          ))}
        </Select>
        <Select label="Members and holds" value={holds} onChange={(event) => isOneOf(['off', 'request', 'start'], event.target.value) && setHolds(event.target.value)} hint="Staff can always put a membership on hold, for as long as they like.">
          <option value="off">Only staff put memberships on hold</option>
          <option value="request">Members can ask for one</option>
          <option value="start">Members can start one themselves</option>
        </Select>
        {holds !== 'off' && (
          <>
            <Field label="Longest hold for members (days)" name="memberHoldMaxDays" type="number" min={1} max={365} required defaultValue={settings.memberHoldMaxDays} />
            <Field label="Holds per member in a year" name="memberHoldsPerYear" type="number" min={1} max={12} required defaultValue={settings.memberHoldsPerYear} />
          </>
        )}
        <Select
          label="Members and their plan"
          value={changes}
          onChange={(event) => isOneOf(['off', 'renewal', 'now'], event.target.value) && setChanges(event.target.value)}
          hint="Members never get money back by changing at once. A plan that costs less begins at the renewal."
        >
          <option value="off">Only staff change plans</option>
          <option value="renewal">Members can change it for their next renewal</option>
          <option value="now">Members can change it at the renewal or at once</option>
        </Select>
      </div>
      {changes !== 'off' && open && (
        <p className="text-sm text-muted" data-testid="open-plans">
          {open.length ? `Members can change to: ${open.map((p) => p.name).join(', ')}.` : 'Members cannot change to any plan yet.'} Choose which on the{' '}
          <Link href="/plans" className="text-brand-ink underline">
            Plans page
          </Link>
          , under “Edit”.
        </p>
      )}
      {saved && (
        <p role="status" className="text-sm font-medium text-success">
          Rules saved.
        </p>
      )}
    </Form>
  );
}
