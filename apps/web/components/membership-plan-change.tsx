'use client';

import { useState, type ReactNode } from 'react';
import { api, failure, type BillingSettings, type MemberPlanSwitchPreview, type Plan, type PlanSwitchPreview, type Subscription } from '@/lib/api';
import { formatDate, formatMoney, planHint, text } from '@/lib/format';
import { useLoad, useRequestId } from '@/lib/hooks';
import { ActionButton, Button, ErrorNote, Field, Form, Loading, Modal, Notice, Select } from '@/app/ui';
import type { MethodChoice } from './family';
import { BookingList } from './membership-holds';
import { isOneOf } from './options';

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
      {open && <SwitchDialog {...{ orgId, sub, methods }} member={settings} plans={choices} onClose={() => setOpen(false)} onDone={() => (setOpen(false), onChanged())} />}
    </>
  );
}

/** What staff are told about a change; members are told a little more. */
type SwitchPreview = PlanSwitchPreview & Partial<MemberPlanSwitchPreview>;

function useSwitchPreview(path: { orgId: string; subscriptionId: string }, query: { planId: string; timing: 'now' | 'renewal' }, member: boolean) {
  const params = { path, query };
  return useLoad<SwitchPreview>(
    () =>
      member
        ? api.GET('/v1/my/orgs/{orgId}/subscriptions/{subscriptionId}/plan-switch-preview', { params })
        : api.GET('/v1/orgs/{orgId}/subscriptions/{subscriptionId}/plan-switch-preview', { params }),
    [path.orgId, path.subscriptionId, query.planId, query.timing, member],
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
  const preview = useSwitchPreview(path, { planId, timing }, !!member);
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
          <Select label="When" value={timing} onChange={(event) => isOneOf(['now', 'renewal'], event.target.value) && setTiming(event.target.value)}>
            <option value="now">{member ? 'Now, and pay the difference' : 'Now, and settle the difference'}</option>
            <option value="renewal">When it renews</option>
          </Select>
        )}
        <ErrorNote>{preview.error}</ErrorNote>
        {!quote && !preview.error && <Loading />}
        {quote && <SwitchQuote sub={sub} quote={quote} timing={timing} plan={plan} member={!!member} />}
        {pays && <SwitchPayment methods={methods} member={!!member} value={payment} onChange={setPayment} />}
      </Form>
    </Modal>
  );
}

/** How the difference is paid: staff may also take it outside OpenJim, members need a stored method. */
function SwitchPayment({ methods, member, value, onChange }: { methods: MethodChoice[]; member: boolean; value: string; onChange: (payment: string) => void }) {
  if (member && methods.length === 0) return <Notice tone="warning">Save a payment method first to change now. You can also change the plan when it renews.</Notice>;
  return (
    <>
      <Select label="Payment" value={value} onChange={(event) => onChange(event.target.value)} hint="If the payment is declined, the plan does not change.">
        {!member && <option value="manual">Paid outside OpenJim (cash/transfer)</option>}
        {methods.map((method) => (
          <option key={method.id} value={method.id}>
            {method.label}
          </option>
        ))}
      </Select>
      {value === 'manual' && <Field label="Note (optional)" name="note" maxLength={200} placeholder="e.g. cash" />}
    </>
  );
}

/** The exact amounts of a change, and what stands in its way. */
function SwitchQuote({
  sub, quote, timing, plan, member,
}: {
  sub: Subscription;
  quote: SwitchPreview;
  /** What was asked for, which the quote may not follow. */
  timing: 'now' | 'renewal';
  plan: Plan;
  member: boolean;
}) {
  const money = (amount: number) => formatMoney(amount, sub.currency);
  const bookings = quote.bookings ?? [];
  return (
    <>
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
      {quote.payBackAmount > 0 && (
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
    </>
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
