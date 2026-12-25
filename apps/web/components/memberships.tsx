'use client';

import { HOLD_REASONS } from '@openjim/contracts/memberships';
import Link from 'next/link';
import { useState, type ReactNode } from 'react';
import { api, failure, type BillingSettings, type FirstCharge, type Hold, type HoldEntry, type HoldPreview, type MemberPlanSwitchPreview, type Plan, type PlanSwitchPreview, type Subscription } from '@/lib/api';
import { dayKey, formatDate, formatDayTime, formatMoney, planHint, text, todayIn, wholeNumber } from '@/lib/format';
import { useLoad, useRequestId } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { ActionButton, Badge, Button, Card, Checkbox, ErrorNote, Field, Form, Loading, LoadError, Modal, Notice, Select, Table, Td, Textarea, Th } from '@/app/ui';
import type { MethodChoice } from './family';

const plusDays = (day: string, n: number): string => new Date(Date.parse(day) + n * 86_400_000).toISOString().slice(0, 10);
const every = (unit: string, count: number) => (count === 1 ? unit : `${count} ${unit}s`);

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

// Holds -----------------------------------------------------------------------------

type Bookings = 'cancel' | 'keep';

const BookingList = ({ bookings }: { bookings: HoldPreview['bookings'] }) => (
  <ul className="max-h-40 space-y-1 overflow-y-auto text-sm">
    {bookings.map((b) => (
      <li key={b.id}>
        {b.name}, {formatDayTime(b.startsAt, b.timezone)}
        {b.waitlisted && <span className="text-muted"> (waitlist)</span>}
      </li>
    ))}
  </ul>
);

function BookingChoice({ bookings }: { bookings: HoldPreview['bookings'] }) {
  if (!bookings.length) return null;
  const one = bookings.length === 1;
  return (
    <fieldset className="space-y-2 rounded-md border border-border p-3">
      <legend className="px-1 text-sm font-medium">{one ? 'One booking in this time' : `${bookings.length} bookings in this time`}</legend>
      <BookingList bookings={bookings} />
      <Select label={one ? 'What happens to it' : 'What happens to them'} name="bookings" required defaultValue="" hint="The membership does not pay for a visit while it is on hold. Someone who keeps a booking needs another way to pay for it.">
        <option value="" disabled>
          Choose…
        </option>
        <option value="cancel">{one ? 'Cancel it' : 'Cancel them'}</option>
        <option value="keep">{one ? 'Keep it' : 'Keep them'}</option>
      </Select>
    </fieldset>
  );
}

const chosenBookings = (form: FormData) => (text(form, 'bookings') as Bookings | undefined) ?? undefined;

function HoldEffect({ preview, waived = false, ends }: { preview: HoldPreview; waived?: boolean; ends: boolean }) {
  return (
    <p className="text-sm text-muted" data-testid="hold-effect">
      {preview.feeAmount > 0 && !waived
        ? `${formatMoney(preview.feeAmount, preview.currency)} is charged when the hold begins, and again for every further ${every(preview.intervalUnit, preview.intervalCount)}. `
        : 'Nothing is charged while it lasts. '}
      {preview.periodEnd ? `The time that is paid for then runs until ${formatDate(preview.periodEnd, preview.timezone)}.` : ends ? '' : 'The paid days that are left are added when it ends.'}
    </p>
  );
}

function useHoldPreview(orgId: string, sub: Subscription, member: boolean, dates: { startsOn: string; endsOn?: string | undefined } | null) {
  const params = { path: { orgId, subscriptionId: sub.id }, query: { startsOn: dates?.startsOn ?? '', ...(dates?.endsOn ? { endsOn: dates.endsOn } : {}) } };
  return useLoad<HoldPreview>(
    dates
      ? () => (member ? api.GET('/v1/my/orgs/{orgId}/subscriptions/{subscriptionId}/hold-preview', { params }) : api.GET('/v1/orgs/{orgId}/subscriptions/{subscriptionId}/hold-preview', { params }))
      : null,
    [orgId, sub.id, member, dates?.startsOn, dates?.endsOn],
  );
}

/** Put a membership on hold. Members see what their gym allows: to ask, or to start one. */
export function HoldDialog({ orgId, sub, member, onClose, onDone }: { orgId: string; sub: Subscription; member?: BillingSettings; onClose: () => void; onDone: () => void }) {
  const today = todayIn(sub.timezone);
  const [startsOn, setStartsOn] = useState(today);
  const [endsOn, setEndsOn] = useState('');
  const [waiveFee, setWaiveFee] = useState(false);
  const request = useRequestId();
  const complete = startsOn && (endsOn || !member);
  const preview = useHoldPreview(orgId, sub, !!member, complete ? { startsOn, endsOn: endsOn || undefined } : null);
  const asks = member?.memberHolds === 'request';
  const path = { orgId, subscriptionId: sub.id };
  return (
    <Modal title={asks ? `Ask to put ${sub.planName} on hold` : `Put ${sub.planName} on hold`} onClose={onClose}>
      <Form
        submit={asks ? 'Send request' : 'Put on hold'}
        onCancel={onClose}
        disabled={!complete || !preview.data || preview.loading}
        onSubmit={async (form) => {
          const note = text(form, 'note');
          const bookings = chosenBookings(form);
          const body = {
            requestId: request.idFor(`${startsOn}/${endsOn}/${bookings}/${waiveFee}`),
            startsOn,
            reason: String(form.get('reason')) as NonNullable<Hold['reason']>,
            ...(endsOn ? { endsOn } : {}),
            ...(note ? { note } : {}),
            ...(bookings ? { bookings } : {}),
          };
          const result = member
            ? await api.POST('/v1/my/orgs/{orgId}/subscriptions/{subscriptionId}/holds', { params: { path }, body })
            : await api.POST('/v1/orgs/{orgId}/subscriptions/{subscriptionId}/holds', { params: { path }, body: { ...body, waiveFee } });
          request.settle(result);
          const message = failure(result, 'Could not put the membership on hold');
          // Someone booked meanwhile: show it, so that it can be decided too.
          if (message) return preview.reload(), message;
          onDone();
        }}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="First day on hold" type="date" required min={today} max={plusDays(today, 365)} value={startsOn} onChange={(event) => setStartsOn(event.target.value)} />
          <Field
            label={member ? 'Runs again on' : 'Runs again on (optional)'}
            type="date"
            required={!!member}
            min={plusDays(startsOn || today, 1)}
            {...(member ? { max: plusDays(startsOn || today, member.memberHoldMaxDays) } : {})}
            value={endsOn}
            onChange={(event) => setEndsOn(event.target.value)}
            hint={member ? `At most ${member.memberHoldMaxDays} days` : 'Leave empty to end it yourself'}
          />
        </div>
        <Select label="Reason" name="reason" defaultValue="travel">
          {Object.entries(HOLD_REASONS).map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </Select>
        <Textarea label={member ? 'Message to the gym (optional)' : 'Note for staff (optional)'} name="note" rows={2} maxLength={500} />
        <ErrorNote>{preview.error}</ErrorNote>
        {preview.data && complete && (
          <>
            {!member && preview.data.feeAmount > 0 && <Checkbox label="Charge no fee for this hold" checked={waiveFee} onChange={(event) => setWaiveFee(event.target.checked)} />}
            <HoldEffect preview={preview.data} waived={waiveFee} ends={!!endsOn} />
            <BookingChoice bookings={preview.data.bookings} />
            {asks && <p className="text-sm text-muted">The gym answers by email. Until then your membership runs as usual.</p>}
          </>
        )}
      </Form>
    </Modal>
  );
}

function ChangeEndDialog({ orgId, sub, hold, onClose, onDone }: { orgId: string; sub: Subscription; hold: Hold; onClose: () => void; onDone: () => void }) {
  const [endsOn, setEndsOn] = useState(hold.endsAt ? dayKey(hold.endsAt, sub.timezone) : '');
  const startsOn = dayKey(hold.startsAt, sub.timezone);
  const today = todayIn(sub.timezone);
  const preview = useHoldPreview(orgId, sub, false, { startsOn, endsOn: endsOn || undefined });
  return (
    <Modal title="Change when the hold ends" onClose={onClose}>
      <Form
        submit="Save"
        onCancel={onClose}
        disabled={!preview.data || preview.loading}
        onSubmit={async (form) => {
          const bookings = chosenBookings(form);
          const result = await api.PATCH('/v1/orgs/{orgId}/holds/{holdId}', { params: { path: { orgId, holdId: hold.id } }, body: { endsOn: endsOn || null, ...(bookings ? { bookings } : {}) } });
          const message = failure(result, 'Could not change the hold');
          if (message) return preview.reload(), message;
          onDone();
        }}
      >
        <Field label="Runs again on (optional)" type="date" min={plusDays(startsOn > today ? startsOn : today, 1)} value={endsOn} onChange={(event) => setEndsOn(event.target.value)} hint="Leave empty to end it yourself" />
        <ErrorNote>{preview.error}</ErrorNote>
        {preview.data && (
          <>
            <HoldEffect preview={preview.data} ends={!!endsOn} />
            <BookingChoice bookings={preview.data.bookings} />
          </>
        )}
      </Form>
    </Modal>
  );
}

function ApproveDialog({ orgId, sub, hold, onClose, onDone }: { orgId: string; sub: Subscription; hold: Hold; onClose: () => void; onDone: () => void }) {
  const [waiveFee, setWaiveFee] = useState(false);
  const wanted = dayKey(hold.startsAt, sub.timezone);
  const today = todayIn(sub.timezone);
  const startsOn = wanted > today ? wanted : today;
  const preview = useHoldPreview(orgId, sub, false, { startsOn, endsOn: hold.endsAt ? dayKey(hold.endsAt, sub.timezone) : undefined });
  return (
    <Modal title="Approve this hold" onClose={onClose}>
      <Form
        submit="Approve"
        onCancel={onClose}
        disabled={!preview.data || preview.loading}
        onSubmit={async (form) => {
          const bookings = chosenBookings(form);
          const result = await api.POST('/v1/orgs/{orgId}/holds/{holdId}/approve', { params: { path: { orgId, holdId: hold.id } }, body: { waiveFee, ...(bookings ? { bookings } : {}) } });
          const message = failure(result, 'Could not approve the hold');
          if (message) return preview.reload(), message;
          onDone();
        }}
      >
        <p className="text-sm">
          {sub.planName} goes on hold {wanted > today ? `on ${formatDate(hold.startsAt, sub.timezone)}` : 'today'}, until {formatDate(hold.endsAt!, sub.timezone)}.
        </p>
        <HoldReason hold={hold} />
        <ErrorNote>{preview.error}</ErrorNote>
        {preview.data && (
          <>
            {preview.data.feeAmount > 0 && <Checkbox label="Charge no fee for this hold" checked={waiveFee} onChange={(event) => setWaiveFee(event.target.checked)} />}
            <HoldEffect preview={preview.data} waived={waiveFee} ends />
            <BookingChoice bookings={preview.data.bookings} />
          </>
        )}
      </Form>
    </Modal>
  );
}

const HoldReason = ({ hold }: { hold: Hold }) => (
  <p className="text-sm text-muted">
    {hold.reason && HOLD_REASONS[hold.reason]}
    {hold.note && `: “${hold.note}”`}
  </p>
);

const endQuestion = (sub: Subscription, hold: Hold) =>
  new Date(hold.startsAt) > new Date()
    ? { title: 'Call off the hold?', body: `${sub.planName} keeps running as if it had never been planned. Bookings that were canceled for it stay canceled.`, action: 'Call it off' }
    : { title: 'End the hold now?', body: `${sub.planName} runs again from now on, and the paid days that were left are added. Bookings that were canceled for it stay canceled.`, action: 'End the hold' };

/** What staff can do about a hold on this membership. */
export function StaffHoldActions({ orgId, sub, onChanged }: { orgId: string; sub: Subscription; onChanged: () => void }) {
  const [dialog, setDialog] = useState<'new' | 'end' | 'approve'>();
  const { hold } = sub;
  const close = () => setDialog(undefined);
  const done = () => (close(), onChanged());
  if (sub.kind !== 'recurring') return null;
  return (
    <>
      {!hold && (
        <Button small variant="secondary" onClick={() => setDialog('new')}>
          Put on hold
        </Button>
      )}
      {hold?.status === 'requested' && (
        <>
          <Button small onClick={() => setDialog('approve')}>
            Approve hold
          </Button>
          <ActionButton
            confirm={{ title: 'Decline the hold?', body: 'The membership runs on as usual, and the member is told by email.', action: 'Decline' }}
            onAction={async () => {
              const result = await api.POST('/v1/orgs/{orgId}/holds/{holdId}/decline', { params: { path: { orgId, holdId: hold.id } } });
              const message = failure(result, 'Could not decline the hold');
              if (message) return message;
              onChanged();
            }}
          >
            Decline hold
          </ActionButton>
        </>
      )}
      {hold && hold.status !== 'requested' && (
        <>
          <Button small variant="secondary" onClick={() => setDialog('end')}>
            Change hold
          </Button>
          <ActionButton
            confirm={endQuestion(sub, hold)}
            onAction={async () => {
              const result = await api.POST('/v1/orgs/{orgId}/holds/{holdId}/end', { params: { path: { orgId, holdId: hold.id } } });
              const message = failure(result, 'Could not end the hold');
              if (message) return message;
              onChanged();
            }}
          >
            End hold
          </ActionButton>
        </>
      )}
      {dialog === 'new' && <HoldDialog orgId={orgId} sub={sub} onClose={close} onDone={done} />}
      {dialog === 'end' && <ChangeEndDialog orgId={orgId} sub={sub} hold={hold!} onClose={close} onDone={done} />}
      {dialog === 'approve' && <ApproveDialog orgId={orgId} sub={sub} hold={hold!} onClose={close} onDone={done} />}
    </>
  );
}

/** What a member can do about a hold on their own membership. */
export function MemberHoldActions({ orgId, sub, settings, onChanged }: { orgId: string; sub: Subscription; settings: BillingSettings | undefined; onChanged: () => void }) {
  const [asking, setAsking] = useState(false);
  const { hold } = sub;
  if (!settings || settings.memberHolds === 'off') return null;
  if (!hold) {
    return (
      <>
        <Button small variant="secondary" onClick={() => setAsking(true)}>
          {settings.memberHolds === 'request' ? 'Ask for a hold' : 'Put on hold'}
        </Button>
        {asking && <HoldDialog orgId={orgId} sub={sub} member={settings} onClose={() => setAsking(false)} onDone={() => (setAsking(false), onChanged())} />}
      </>
    );
  }
  if (hold.status !== 'requested' && settings.memberHolds !== 'start') return null;
  return (
    <ActionButton
      confirm={hold.status === 'requested' ? { title: 'Withdraw your request?', body: 'Your membership runs on as usual.', action: 'Withdraw' } : endQuestion(sub, hold)}
      onAction={async () => {
        const result = await api.POST('/v1/my/orgs/{orgId}/holds/{holdId}/end', { params: { path: { orgId, holdId: hold.id } } });
        const message = failure(result, 'Could not end the hold');
        if (message) return message;
        onChanged();
      }}
    >
      {hold.status === 'requested' ? 'Withdraw request' : 'End hold'}
    </ActionButton>
  );
}

const HOLD_STATUS = { requested: ['warn', 'Asked for'], scheduled: ['info', 'To come'], active: ['info', 'On hold'] } as const;

/** Everyone on hold, with requests on top. Nothing at gyms without any. */
export function HoldsCard() {
  const { orgId, can } = useStaff();
  const read = can('billing.read');
  const holds = useLoad<HoldEntry[]>(read ? () => api.GET('/v1/orgs/{orgId}/holds', { params: { path: { orgId } } }) : null, [orgId, read]);
  if (!holds.error && !holds.data?.length) return null;
  return (
    <div className="mb-6">
      <Card title="Memberships on hold">
        <LoadError error={holds.error} onRetry={holds.reload} />
        {holds.data && (
          <Table
            caption="Memberships on hold"
            head={
              <>
                <Th>Person</Th>
                <Th>Membership</Th>
                <Th>Dates</Th>
                <Th>Reason</Th>
                <Th>Status</Th>
              </>
            }
          >
            {holds.data.map((h) => {
              const [tone, label] = HOLD_STATUS[h.status as keyof typeof HOLD_STATUS];
              return (
                <tr key={h.id}>
                  <Td>
                    <Link href={`/people/${h.person.id}?tab=memberships`} className="font-medium text-brand underline">
                      {h.person.firstName} {h.person.lastName}
                    </Link>
                  </Td>
                  <Td>{h.planName}</Td>
                  <Td>
                    {formatDate(h.startsAt, h.timezone)} {h.endsAt ? `to ${formatDate(h.endsAt, h.timezone)}` : 'until ended'}
                  </Td>
                  <Td>{HOLD_REASONS[h.reason]}</Td>
                  <Td>
                    <Badge tone={tone}>{label}</Badge>
                  </Td>
                </tr>
              );
            })}
          </Table>
        )}
      </Card>
    </div>
  );
}

// Changing the plan -------------------------------------------------------------------

/** The plans a membership can change to, of those someone may choose from. */
const switchChoices = (sub: Subscription, plans: Plan[]) => plans.filter((p) => p.active && p.kind === 'recurring' && p.id !== sub.planId && p.currency === sub.currency);

/** Switch to another plan, with the exact amounts before anything happens. */
export function SwitchPlanButton({
  orgId, sub, plans, methods, onChanged,
}: {
  orgId: string;
  sub: Subscription;
  plans: Plan[];
  methods: MethodChoice[];
  onChanged: () => void;
}) {
  const [open, setOpen] = useState(false);
  const path = { orgId, subscriptionId: sub.id };
  const choices = switchChoices(sub, plans);
  if (sub.kind !== 'recurring') return null;
  return (
    <>
      {choices.length > 0 && !sub.cancelAtPeriodEnd && (
        <Button small variant="secondary" onClick={() => setOpen(true)}>
          Change plan
        </Button>
      )}
      {sub.nextPlan && (
        <ActionButton
          confirm={{ title: 'Keep the current plan?', body: `${sub.planName} renews as before and does not change to ${sub.nextPlan.name}.`, action: `Keep ${sub.planName}` }}
          onAction={async () => {
            const message = failure(await api.DELETE('/v1/orgs/{orgId}/subscriptions/{subscriptionId}/plan-switch', { params: { path } }), 'Could not call off the change');
            if (message) return message;
            onChanged();
          }}
        >
          Call off change
        </ActionButton>
      )}
      {open && <SwitchDialog {...{ orgId, sub, methods }} plans={choices} onClose={() => setOpen(false)} onDone={() => (setOpen(false), onChanged())} />}
    </>
  );
}

/** What members can do about their own plan, or that of someone they pay for, as far as the gym lets them. */
export function MemberPlanActions({
  orgId, sub, settings, plans, methods, onChanged,
}: {
  orgId: string;
  sub: Subscription;
  settings: BillingSettings | undefined;
  plans: Plan[];
  methods: MethodChoice[];
  onChanged: () => void;
}) {
  const [open, setOpen] = useState(false);
  const choices = switchChoices(sub, plans).filter((p) => p.membersMayChoose);
  const planned = sub.nextPlan;
  const may = settings && settings.memberPlanChanges !== 'off' && !(planned && !planned.byMember);
  return (
    <>
      {may && choices.length > 0 && !sub.cancelAtPeriodEnd && (
        <Button small variant="secondary" onClick={() => setOpen(true)}>
          Change plan
        </Button>
      )}
      {planned?.byMember && (
        <ActionButton
          confirm={{ title: 'Withdraw the change?', body: `${sub.planName} renews as before and does not change to ${planned.name}.`, action: `Keep ${sub.planName}` }}
          onAction={async () => {
            const message = failure(await api.DELETE('/v1/my/orgs/{orgId}/subscriptions/{subscriptionId}/plan-switch', { params: { path: { orgId, subscriptionId: sub.id } } }), 'Could not withdraw the change');
            if (message) return message;
            onChanged();
          }}
        >
          Withdraw change
        </ActionButton>
      )}
      {open && <SwitchDialog {...{ orgId, sub, methods }} member={settings!} plans={choices} onClose={() => setOpen(false)} onDone={() => (setOpen(false), onChanged())} />}
    </>
  );
}

function SwitchDialog({
  orgId, sub, plans, methods, member, onClose, onDone,
}: {
  orgId: string;
  sub: Subscription;
  plans: Plan[];
  methods: MethodChoice[];
  /** What the gym allows, when it is a member who changes the plan. */
  member?: BillingSettings;
  onClose: () => void;
  onDone: () => void;
}) {
  const [planId, setPlanId] = useState(plans[0]!.id);
  const [timing, setTiming] = useState<'now' | 'renewal'>(member ? 'renewal' : 'now');
  const [payment, setPayment] = useState(sub.paymentMethodId && methods.some((m) => m.id === sub.paymentMethodId) ? sub.paymentMethodId : member ? (methods[0]?.id ?? '') : 'manual');
  const request = useRequestId();
  const path = { orgId, subscriptionId: sub.id };
  const params = { path, query: { planId, timing } };
  const preview = useLoad<PlanSwitchPreview & Partial<MemberPlanSwitchPreview>>(
    () =>
      member
        ? api.GET('/v1/my/orgs/{orgId}/subscriptions/{subscriptionId}/plan-switch-preview', { params })
        : api.GET('/v1/orgs/{orgId}/subscriptions/{subscriptionId}/plan-switch-preview', { params }),
    [orgId, sub.id, planId, timing, !!member],
  );
  const plan = plans.find((p) => p.id === planId)!;
  const quote = preview.loading ? undefined : preview.data;
  const money = (amount: number) => formatMoney(amount, sub.currency);
  const pays = quote?.timing === 'now' && quote.amount > 0;
  const bookings = quote?.bookings ?? [];
  const submit = pays ? `Change plan and ${member ? 'pay' : 'take'} ${money(quote.amount)}` : quote?.payBackAmount ? `Change plan and return ${money(quote.payBackAmount)}` : 'Change plan';
  return (
    <Modal title={`Change ${sub.planName} to another plan`} onClose={onClose}>
      <Form
        submit={submit}
        busy="Changing…"
        onCancel={onClose}
        disabled={!quote || bookings.length > 0 || (pays && !payment)}
        onSubmit={async (form) => {
          if (!quote) return;
          const note = text(form, 'note');
          const body = {
            requestId: request.idFor(`${planId}/${timing}/${payment}/${quote.amount}/${quote.payBackAmount}/${quote.credits}`),
            planId,
            timing,
            expectedAmount: quote.amount,
            ...(pays ? { payment: payment === 'manual' ? { type: 'manual' as const, ...(note ? { note } : {}) } : { type: 'method' as const, paymentMethodId: payment } } : {}),
          };
          const result = member
            ? await api.POST('/v1/my/orgs/{orgId}/subscriptions/{subscriptionId}/plan-switch', { params: { path }, body: { ...body, expectedCredits: quote.credits } })
            : await api.POST('/v1/orgs/{orgId}/subscriptions/{subscriptionId}/plan-switch', { params: { path }, body: { ...body, expectedPayBackAmount: quote.payBackAmount } });
          request.settle(result);
          const message = failure(result, 'Could not change the plan');
          if (message) {
            // While the outcome is unknown the same request has to be sent again, for the amounts it was made with.
            if (result.response.status < 500) preview.reload();
            return message;
          }
          onDone();
        }}
      >
        <Select label="New plan" value={planId} onChange={(event) => setPlanId(event.target.value)} hint={planHint(plan)}>
          {plans.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name} · {formatMoney(p.totalAmount, p.currency)}
            </option>
          ))}
        </Select>
        {(!member || member.memberPlanChanges === 'now') && (
          <Select label="When" value={timing} onChange={(event) => setTiming(event.target.value as typeof timing)}>
            <option value="now">{member ? 'Now, and pay the difference' : 'Now, and settle the difference'}</option>
            <option value="renewal">When it renews</option>
          </Select>
        )}
        <ErrorNote>{preview.error}</ErrorNote>
        {!quote && !preview.error && <Loading />}
        {quote && (
          <div className="space-y-3 rounded-md border border-border p-3 text-sm" data-testid="switch-preview">
            <dl className="space-y-1">
              {quote.lines.map((line) => (
                <PreviewLine key={line.description} label={line.description} value={money(line.amount)} />
              ))}
              {quote.taxAmount !== 0 && <PreviewLine label="Tax included" value={money(quote.taxAmount)} />}
              <PreviewLine label={timing === 'now' ? 'To pay now' : `To pay on ${formatDate(quote.startsAt, quote.timezone)}`} value={money(quote.amount)} strong />
              {quote.payBackAmount > 0 && <PreviewLine label="To return" value={money(quote.payBackAmount)} strong />}
            </dl>
            {member && <p className="text-muted">{creditsEffect(sub, quote)}</p>}
            <p className="text-muted">
              {!member && quote.credits !== null && `${quote.credits} ${quote.credits === 1 ? 'credit' : 'credits'} until ${formatDate(quote.periodEnd, quote.timezone)}. `}
              {timing === 'now' ? 'Renews' : 'After that it renews'} on {formatDate(quote.periodEnd, quote.timezone)} for {money(quote.renewalAmount)}.
            </p>
          </div>
        )}
        {quote && quote.payBackAmount > 0 && (
          <Notice>
            The unused days are worth more than the new plan costs, so the difference goes back to how it was paid.
            {quote.payBackByHand && ' Some of it was paid outside OpenJim: hand that part back yourself.'}
          </Notice>
        )}
        {bookings.length > 0 && (
          <Notice tone="warning">
            <p className="mb-2">{plan.name} does not pay for {bookings.length === 1 ? 'this booking' : 'these bookings'}. Cancel {bookings.length === 1 ? 'it' : 'them'} first, or change the plan when it renews.</p>
            <BookingList bookings={bookings} />
          </Notice>
        )}
        {pays && member && methods.length === 0 && <Notice tone="warning">Save a payment method first to change now. You can also change the plan when it renews.</Notice>}
        {pays && (!member || methods.length > 0) && (
          <>
            <Select label="Payment" value={payment} onChange={(event) => setPayment(event.target.value)} hint="If the payment is declined, the plan does not change.">
              {!member && <option value="manual">Paid outside OpenJim (cash/transfer)</option>}
              {methods.map((method) => (
                <option key={method.id} value={method.id}>
                  {method.label}
                </option>
              ))}
            </Select>
            {payment === 'manual' && <Field label="Note (optional)" name="note" maxLength={200} placeholder="e.g. cash" />}
          </>
        )}
      </Form>
    </Modal>
  );
}

/** What a change does to the credits a member has. */
function creditsEffect(sub: Subscription, { credits, timing, periodEnd, timezone }: PlanSwitchPreview): string {
  const has = `${credits} ${credits === 1 ? 'credit' : 'credits'}`;
  if (timing === 'renewal') {
    const until = sub.creditsRemaining ? 'Credits that are left can be used until then. ' : '';
    return `${until}${credits === null ? 'From then on you can book without a limit.' : `From then on it comes with ${has} a period.`}`;
  }
  if (credits === null) return 'After the change you can book without a limit.';
  return `After the change ${has} ${credits === 1 ? 'is' : 'are'} left until ${formatDate(periodEnd, timezone)}. What was used in this period counts.`;
}

const PreviewLine = ({ label, value, strong = false }: { label: ReactNode; value: string; strong?: boolean }) => (
  <div className={`flex justify-between gap-4 ${strong ? 'font-semibold' : ''}`}>
    <dt className="min-w-0">{label}</dt>
    <dd className="text-right whitespace-nowrap">{value}</dd>
  </div>
);

/** Money a change of plan still owes the member because the provider rejected the refund. */
export function PayBackNotice({ orgId, sub, onChanged }: { orgId: string; sub: Subscription; onChanged: () => void }) {
  if (sub.payBackDue === 0) return null;
  const amount = formatMoney(sub.payBackDue, sub.currency);
  const pay = async (method: 'refund' | 'by_hand') => {
    const result = await api.POST('/v1/orgs/{orgId}/subscriptions/{subscriptionId}/pay-back', { params: { path: { orgId, subscriptionId: sub.id } }, body: { method } });
    const message = failure(result, 'Could not pay it back');
    if (message) return message;
    onChanged();
  };
  return (
    <div className="mb-4">
      <Notice tone="warning">
        <p>
          {amount} is still to be returned for the change to {sub.planName}. The payment provider rejected the refund.
        </p>
        <span className="mt-2 flex flex-wrap gap-2">
          <ActionButton busy="Refunding…" onAction={() => pay('refund')}>
            Try the refund again
          </ActionButton>
          <ActionButton confirm={{ title: 'Returned by hand?', body: `Record that ${amount} was handed or transferred to the member. No refund is sent.`, action: 'Record it' }} onAction={() => pay('by_hand')}>
            Returned by hand
          </ActionButton>
        </span>
      </Notice>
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
        <Select label="Members and holds" value={holds} onChange={(event) => setHolds(event.target.value as typeof holds)} hint="Staff can always put a membership on hold, for as long as they like.">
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
          onChange={(event) => setChanges(event.target.value as typeof changes)}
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
          <Link href="/plans" className="text-brand underline">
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
