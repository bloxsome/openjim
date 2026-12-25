'use client';

import { useState } from 'react';
import { AddMyPaymentMethod, CancelMembershipButton, InvoiceBreakdown, InvoiceStatus, methodLabel, SubscriptionStatus, subscriptionCredits } from '@/components/billing';
import { MemberHoldActions } from '@/components/membership-holds';
import { MemberPlanActions } from '@/components/membership-plan-change';
import { membershipOutlook, StartDay, useFirstCharge } from '@/components/memberships';
import { api, errorCode, failure, type BillingSettings, type Invoice, type InvoiceDetail, type PaymentMethod, type Plan, type Subscription } from '@/lib/api';
import { formatDate, formatMoney, planHint } from '@/lib/format';
import { useLoad, useRequestId, type Loaded } from '@/lib/hooks';
import { useMembership } from '@/lib/session';
import { ActionButton, Badge, Button, Card, ErrorNote, Form, Loading, Modal, Select } from '../ui';

export function MembershipRow({
  orgId,
  sub,
  settings,
  plans,
  paidForOther = false,
  methods,
  labels,
  onChanged,
}: {
  orgId: string;
  sub: Subscription;
  /** What members may do about holds and plans. */
  settings: BillingSettings | undefined;
  plans: Plan[] | undefined;
  /** Listed because the member pays for it. */
  paidForOther?: boolean;
  methods: PaymentMethod[];
  labels: Record<string, string>;
  onChanged: () => void;
}) {
  const [changing, setChanging] = useState(false);
  const { personId, payer, mayPay } = useMembership();
  // A change of plan is up to whoever pays.
  const decides = paidForOther || (sub.paidBy ? sub.paidBy.personId === personId : mayPay || !payer);
  const subPath = { orgId, subscriptionId: sub.id };
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm">
      <span className="min-w-0">
        <span className="font-medium">{paidForOther ? `${sub.personName}: ${sub.planName}` : sub.planName}</span> <SubscriptionStatus subscription={sub} />
        {sub.paidBy && !paidForOther && <span className="block text-muted">Paid by {sub.paidBy.name}</span>}
        <span className="block text-muted">
          Credits: {subscriptionCredits(sub)}
          {membershipOutlook(sub).map((line) => (
            <span key={line} className="block">
              {line}
            </span>
          ))}
        </span>
        {sub.status === 'past_due' && <span className="block text-danger">A payment failed. Choose another payment method to try again.</span>}
      </span>
      {sub.kind === 'recurring' && (
        <span className="flex flex-wrap gap-2">
          {!paidForOther && <MemberHoldActions orgId={orgId} sub={sub} settings={settings} onChanged={onChanged} />}
          {decides && <MemberPlanActions orgId={orgId} sub={sub} settings={settings} plans={plans ?? []} methods={methods.map((m) => ({ id: m.id, label: methodLabel(m, labels) }))} onChanged={onChanged} />}
          {methods.length > 0 && (
            <Button small variant="secondary" onClick={() => setChanging(true)}>
              Change payment method
            </Button>
          )}
          {sub.cancelAtPeriodEnd ? (
            <ActionButton
              onAction={async () => {
                const result = await api.POST('/v1/my/orgs/{orgId}/subscriptions/{subscriptionId}/resume', { params: { path: subPath } });
                const message = failure(result, 'Could not resume');
                if (message) return message;
                onChanged();
              }}
            >
              Keep membership
            </ActionButton>
          ) : (
            <CancelMembershipButton
              variant="danger"
              confirm={{
                title: 'Cancel membership?',
                body: `${sub.planName} stays active until ${sub.currentPeriodEnd ? formatDate(sub.currentPeriodEnd, sub.timezone) : 'the end of the period you paid for'} and is not charged again.`,
                action: 'Cancel membership',
              }}
              onCancel={async (reason) => {
                const result = await api.POST('/v1/my/orgs/{orgId}/subscriptions/{subscriptionId}/cancel', { params: { path: subPath }, body: { atPeriodEnd: true, reason } });
                const message = failure(result, 'Could not cancel');
                if (message) return message;
                onChanged();
              }}
            >
              Cancel membership
            </CancelMembershipButton>
          )}
        </span>
      )}
      {changing && (
        <Modal title="Change payment method" onClose={() => setChanging(false)}>
          <Form
            submit="Use this method"
            onCancel={() => setChanging(false)}
            onSubmit={async (form) => {
              const result = await api.PUT('/v1/my/orgs/{orgId}/subscriptions/{subscriptionId}/payment-method', {
                params: { path: subPath },
                body: { paymentMethodId: String(form.get('paymentMethodId')) },
              });
              const message = failure(result, 'Could not change the payment method');
              if (message) return message;
              setChanging(false);
              onChanged();
            }}
          >
            <p className="text-sm text-muted">Future charges for {sub.planName} go to this method. An overdue payment is retried on it straight away.</p>
            <Select label="Payment method" name="paymentMethodId">
              {methods.map((method) => (
                <option key={method.id} value={method.id}>
                  {methodLabel(method, labels)}
                </option>
              ))}
            </Select>
          </Form>
        </Modal>
      )}
    </li>
  );
}

/** The plans for sale, to buy with a saved payment method, and the payment methods themselves. */
export function BuyAPlan({
  plans,
  methods,
  labels,
  onChanged,
  onMethodAdded,
}: {
  plans: Loaded<Plan[]>;
  methods: Loaded<PaymentMethod[]>;
  labels: Record<string, string>;
  onChanged: () => void;
  onMethodAdded: () => void;
}) {
  const { orgId, child, payer, mayPay } = useMembership();
  return (
    <Card title={child ? `Buy a plan for ${child.firstName}` : 'Buy a plan'} id="buy-a-plan">
      <ErrorNote>{plans.error ?? methods.error}</ErrorNote>
      {!mayPay && (
        <p className="text-sm text-muted">
          {payer ? `${payer.name} pays for your family.` : 'Nobody is set up to pay for your family.'} The gym can sell {child?.firstName} a plan at the front desk, or change who pays.
        </p>
      )}
      {mayPay && (!plans.data || !methods.data) && !plans.error && !methods.error && <Loading />}
      {mayPay && plans.data && methods.data && (
        <div className="space-y-5">
          {plans.data.length === 0 ? (
            <p className="text-sm text-muted">This gym has no plans for sale online. Ask at the front desk.</p>
          ) : methods.data.length > 0 ? (
            <BuyForm orgId={orgId} plans={plans.data} methods={methods.data} labels={labels} onBought={onChanged} onAttempted={onChanged} />
          ) : (
            <>
              <ul className="divide-y divide-border text-sm">
                {plans.data.map((plan) => (
                  <li key={plan.id} className="flex flex-wrap justify-between gap-2 py-2">
                    <span>
                      <span className="font-medium">{plan.name}</span>
                      <span className="block text-xs text-muted">{planHint(plan)}</span>
                    </span>
                    <span>{formatMoney(plan.totalAmount, plan.currency)}</span>
                  </li>
                ))}
              </ul>
              <p className="text-sm text-muted">To buy online, save a payment method first. You can also pay at the front desk.</p>
            </>
          )}
          <div className="border-t border-border pt-4">
            <h3 className="mb-2 text-sm font-semibold">{child ? 'Your own payment methods' : 'Payment methods'}</h3>
            {methods.data.length > 0 && (
              <ul className="mb-3 divide-y divide-border text-sm">
                {methods.data.map((method) => (
                  <li key={method.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <span>
                      {methodLabel(method, labels)} {method.isDefault && <Badge>Default</Badge>}
                    </span>
                    <ActionButton
                      variant="danger"
                      confirm={{ title: 'Remove payment method?', body: `Remove “${methodLabel(method, labels)}”?`, action: 'Remove' }}
                      onAction={async () => {
                        const result = await api.DELETE('/v1/my/orgs/{orgId}/payment-methods/{methodId}', {
                          params: { path: { orgId, methodId: method.id } },
                        });
                        const message = failure(result, 'Could not remove the payment method');
                        if (message) return message;
                        methods.reload();
                      }}
                    >
                      Remove
                    </ActionButton>
                  </li>
                ))}
              </ul>
            )}
            <AddMyPaymentMethod orgId={orgId} methods={methods} onAdded={onMethodAdded} />
          </div>
        </div>
      )}
    </Card>
  );
}

function BuyForm({
  orgId,
  plans,
  methods,
  labels,
  onBought,
  onAttempted,
}: {
  orgId: string;
  plans: Plan[];
  methods: PaymentMethod[];
  labels: Record<string, string>;
  onBought: () => void;
  onAttempted: () => void;
}) {
  const [planId, setPlanId] = useState(plans[0]!.id);
  const [bought, setBought] = useState<string>();
  const request = useRequestId();
  const plan = plans.find((p) => p.id === planId) ?? plans[0]!;
  const [startsOn, setStartsOn] = useState('');
  const charge = useFirstCharge(orgId, plan, startsOn, true);
  return (
    <Form
      submit={charge.data ? `Buy for ${formatMoney(charge.data.amount, plan.currency)}` : 'Buy'}
      disabled={charge.loading || !charge.data}
      busy="Paying…"
      onSubmit={async (form) => {
        setBought(undefined);
        const result = await api.POST('/v1/my/orgs/{orgId}/subscriptions', {
          params: { path: { orgId } },
          body: {
            requestId: request.idFor(),
            planId: plan.id,
            payment: { type: 'method', paymentMethodId: String(form.get('paymentMethodId')) },
            ...(plan.kind === 'recurring' && startsOn ? { startsOn } : {}),
          },
        });
        request.settle(result);
        const message = failure(result, 'Could not complete the purchase');
        if (message) {
          onAttempted();
          // This form cannot be closed and opened again.
          if (errorCode(result.error) === 'already_sent') return `${message}. Reload this page to buy something else.`;
          return message;
        }
        setBought(plan.name);
        onBought();
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Select label="Plan" value={planId} onChange={(event) => setPlanId(event.target.value)} hint={planHint(plan)}>
          {plans.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name} · {formatMoney(p.totalAmount, p.currency)}
            </option>
          ))}
        </Select>
        <Select label="Pay with" name="paymentMethodId" defaultValue={methods.find((m) => m.isDefault)?.id ?? methods[0]?.id}>
          {methods.map((method) => (
            <option key={method.id} value={method.id}>
              {methodLabel(method, labels)}
            </option>
          ))}
        </Select>
      </div>
      <StartDay plan={plan} charge={charge} value={startsOn} onChange={setStartsOn} />
      {bought && (
        <p role="status" className="text-sm text-success">
          You bought {bought}.
        </p>
      )}
    </Form>
  );
}

export function Invoices({ invoices, onOpen }: { invoices: Loaded<Invoice[]>; onOpen: (invoice: Invoice) => void }) {
  const { personId, timezone, child } = useMembership();
  return (
    <Card title={child ? `${child.firstName}’s invoices` : 'Invoices'}>
      <ErrorNote>{invoices.error}</ErrorNote>
      {!invoices.data && !invoices.error && <Loading />}
      {invoices.data?.length === 0 && <p className="text-sm text-muted">No invoices yet. They appear here when something is bought.</p>}
      {invoices.data && invoices.data.length > 0 && (
        <ul aria-label="My invoices" className="divide-y divide-border text-sm">
          {invoices.data.map((invoice) => (
            <li key={invoice.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span>
                <button type="button" onClick={() => onOpen(invoice)} className="text-left font-medium text-brand-ink underline">
                  {invoice.description}
                </button>
                <span className="block text-xs text-muted">
                  {formatDate(invoice.createdAt, timezone)}
                  {forWhom(invoice, child?.personId ?? personId)}
                </span>
              </span>
              <span className="flex items-center gap-2">
                {formatMoney(invoice.amount, invoice.currency)} <InvoiceStatus invoice={invoice} />
              </span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/** Says whom an invoice is for, or who pays it, where that is not the person whose list it is in. */
function forWhom(invoice: Invoice, personId: string): string {
  if (invoice.personId !== personId) return ` · for ${invoice.personName}`;
  return invoice.payer ? ` · paid by ${invoice.payer.name}` : '';
}

export function MyInvoice({ invoice }: { invoice: Invoice }) {
  const { orgId, timezone } = useMembership();
  const detail = useLoad<InvoiceDetail>(
    () => api.GET('/v1/my/orgs/{orgId}/invoices/{invoiceId}', { params: { path: { orgId, invoiceId: invoice.id } } }),
    [orgId, invoice.id],
  );
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted">
        {formatDate(invoice.createdAt, timezone)} <InvoiceStatus invoice={invoice} />
        {invoice.payer && ` For ${invoice.personName}, paid by ${invoice.payer.name}.`}
      </p>
      <ErrorNote>{detail.error}</ErrorNote>
      {!detail.data && !detail.error && <Loading />}
      {detail.data && <InvoiceBreakdown invoice={detail.data} />}
    </div>
  );
}
