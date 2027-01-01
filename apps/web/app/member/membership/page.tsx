'use client';

import { useState } from 'react';
import { AddMyPaymentMethod, InvoiceStatus } from '@/components/billing';
import { methodLabel, useTestLabels } from '@/components/payment-method-label';
import { Few } from '@/components/few';
import { api, failure, type BillingSettings, type Invoice, type PaymentMethod, type Plan, type Subscription } from '@/lib/api';
import { formatDate, formatMoney, planHint } from '@/lib/format';
import { useHashScroll, useLoad, type Loaded } from '@/lib/hooks';
import { useMembership } from '@/lib/session';
import { ActionButton, Badge, Card, ErrorNote, Loading, Modal } from '../../ui';
import { BuyForm, forWhom, MembershipRow, MyInvoice } from '../billing';
import { isCurrent, usePaidFor } from '../current-memberships';

/** What they hold, what they can buy, what they pay with and what they paid. */
export default function MemberMembershipPage() {
  const { orgId, child, mayPay } = useMembership();
  const path = { orgId };
  const [methodTick, setMethodTick] = useState(0);
  const labels = useTestLabels(methodTick);
  const settings = useLoad<BillingSettings>(() => api.GET('/v1/my/orgs/{orgId}/billing-settings', { params: { path } }), [orgId]);
  const subscriptions = useLoad<Subscription[]>(() => api.GET('/v1/my/orgs/{orgId}/subscriptions', { params: { path } }), [orgId]);
  const paidFor = usePaidFor();
  const plans = useLoad<Plan[]>(() => api.GET('/v1/my/orgs/{orgId}/plans', { params: { path } }), [orgId]);
  const methods = useLoad<PaymentMethod[]>(() => api.GET('/v1/my/orgs/{orgId}/payment-methods', { params: { path } }), [orgId, methodTick]);
  const invoices = useLoad<Invoice[]>(() => api.GET('/v1/my/orgs/{orgId}/invoices', { params: { path } }), [orgId]);
  const refresh = () => {
    subscriptions.reload();
    paidFor.reload();
    invoices.reload();
  };
  const settled = (l: Pick<Loaded<unknown>, 'data' | 'error'>) => !!(l.data || l.error);
  // Whatever stands above the plans is there by then, and does not push them away again.
  useHashScroll([subscriptions, plans, methods].every(settled) && (!!child || settled(paidFor)));

  const current = subscriptions.data?.filter(isCurrent);
  const shared = { orgId, settings: settings.data, plans: plans.data, labels, onChanged: refresh };

  return (
    <div className="space-y-6 lg:grid lg:grid-cols-[minmax(0,1fr)_23rem] lg:items-start lg:gap-6 lg:space-y-0">
      <div className="space-y-6">
        <Card title={child ? `${child.firstName}’s memberships` : 'My memberships'}>
          <ErrorNote>{subscriptions.error}</ErrorNote>
          {!subscriptions.data && !subscriptions.error && <Loading />}
          {current?.length === 0 && (
            <p className="text-sm text-muted">
              {child ? `${child.firstName} has` : 'You have'} no active membership or class pack. {mayPay ? 'Choose a plan below to book classes.' : 'Ask the gym about one.'}
            </p>
          )}
          {!!current?.length && (
            <ul className="-my-3 divide-y divide-border">
              {current.map((sub) => (
                <MembershipRow key={sub.id} sub={sub} methods={(mayPay && methods.data) || []} {...shared} />
              ))}
            </ul>
          )}
        </Card>
        {!!paidFor.data?.length && (
          <Card title="Memberships you pay for">
            <ul aria-label="Memberships you pay for" className="-my-3 divide-y divide-border">
              {paidFor.data.map((sub) => (
                <MembershipRow key={sub.id} sub={sub} paidForOther methods={methods.data ?? []} {...shared} />
              ))}
            </ul>
          </Card>
        )}
        <BuyAPlan plans={plans} methods={methods} labels={labels} onChanged={refresh} />
      </div>
      <div className="space-y-6">
        {mayPay && <PaymentMethods methods={methods} labels={labels} onAdded={() => setMethodTick((t) => t + 1)} />}
        <Invoices invoices={invoices} />
      </div>
    </div>
  );
}

function BuyAPlan({ plans, methods, labels, onChanged }: { plans: Loaded<Plan[]>; methods: Loaded<PaymentMethod[]>; labels: Record<string, string>; onChanged: () => void }) {
  const { orgId, child, payer, mayPay } = useMembership();
  return (
    <Card title={child ? `Buy a plan for ${child.firstName}` : 'Buy a plan'} id="buy-a-plan">
      <ErrorNote>{plans.error}</ErrorNote>
      {!mayPay && (
        <p className="text-sm text-muted">
          {payer ? `${payer.name} pays for your family.` : 'Nobody is set up to pay for your family.'} The gym can sell {child?.firstName} a plan at the front desk, or change who pays.
        </p>
      )}
      {mayPay && (!plans.data || !methods.data) && !plans.error && !methods.error && <Loading />}
      {mayPay && plans.data?.length === 0 && <p className="text-sm text-muted">This gym has no plans for sale online. Ask at the front desk.</p>}
      {mayPay && !!plans.data?.length && !!methods.data?.length && (
        <BuyForm orgId={orgId} plans={plans.data} methods={methods.data} labels={labels} onBought={onChanged} onAttempted={onChanged} />
      )}
      {mayPay && !!plans.data?.length && methods.data?.length === 0 && (
        <>
          <ul className="-mt-2 divide-y divide-border text-sm">
            {plans.data.map((plan) => (
              <li key={plan.id} className="flex justify-between gap-3 py-2.5">
                <span className="min-w-0">
                  <span className="font-semibold">{plan.name}</span>
                  <span className="block text-xs text-muted">{planHint(plan)}</span>
                </span>
                <span className="font-semibold tabular-nums">{formatMoney(plan.totalAmount, plan.currency)}</span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-sm text-muted">
            To buy online, first{' '}
            <a href="#payment-methods" className="font-semibold text-brand-ink underline">
              save a payment method
            </a>
            . You can also pay at the front desk.
          </p>
        </>
      )}
    </Card>
  );
}

function PaymentMethods({ methods, labels, onAdded }: { methods: Loaded<PaymentMethod[]>; labels: Record<string, string>; onAdded: () => void }) {
  const { orgId, child } = useMembership();
  return (
    <Card title={child ? 'Your own payment methods' : 'Payment methods'} id="payment-methods">
      <ErrorNote>{methods.error}</ErrorNote>
      {!methods.data && !methods.error && <Loading />}
      {methods.data && (
        <>
          {methods.data.length > 0 && (
            <ul className="-mt-2 mb-3 divide-y divide-border text-sm">
              {methods.data.map((method) => (
                <li key={method.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <span>
                    {methodLabel(method, labels)} {method.isDefault && <Badge>Default</Badge>}
                  </span>
                  <ActionButton
                    variant="danger"
                    confirm={{ title: 'Remove payment method?', body: `Remove “${methodLabel(method, labels)}”?`, action: 'Remove' }}
                    onAction={async () => {
                      const result = await api.DELETE('/v1/my/orgs/{orgId}/payment-methods/{methodId}', { params: { path: { orgId, methodId: method.id } } });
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
          <AddMyPaymentMethod orgId={orgId} methods={methods} onAdded={onAdded} />
        </>
      )}
    </Card>
  );
}

function Invoices({ invoices }: { invoices: Loaded<Invoice[]> }) {
  const { timezone, personId, child } = useMembership();
  const [open, setOpen] = useState<Invoice>();
  return (
    <Card title={child ? `${child.firstName}’s invoices` : 'Invoices'} id="invoices">
      <ErrorNote>{invoices.error}</ErrorNote>
      {!invoices.data && !invoices.error && <Loading />}
      {invoices.data?.length === 0 && <p className="text-sm text-muted">No invoices yet. They appear here when something is bought.</p>}
      {!!invoices.data?.length && (
        <Few items={invoices.data} few={10} noun="invoices">
          {(shown) => (
            <ul aria-label="My invoices" className="-my-2.5 divide-y divide-border text-sm">
              {shown.map((invoice) => (
                <li key={invoice.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                  <span className="min-w-0">
                    <button type="button" onClick={() => setOpen(invoice)} className="text-left font-semibold text-brand-ink underline coarse:py-1.5">
                      {invoice.description}
                    </button>
                    <span className="block text-xs text-muted">
                      {formatDate(invoice.createdAt, timezone)}
                      {forWhom(invoice, child?.personId ?? personId)}
                    </span>
                  </span>
                  <span className="flex items-center gap-2 tabular-nums">
                    {formatMoney(invoice.amount, invoice.currency)} <InvoiceStatus invoice={invoice} />
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Few>
      )}
      {open && (
        <Modal title="Invoice" onClose={() => setOpen(undefined)} wide>
          <MyInvoice invoice={open} />
        </Modal>
      )}
    </Card>
  );
}
