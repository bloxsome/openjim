'use client';

import Link from 'next/link';
import { useState, type ComponentProps, type ReactNode } from 'react';
import { api, failure, type Family, type Person, type Plan, type ProviderInfo, type Subscription } from '@/lib/api';
import { formatDate, formatMoney, fullName, planHint, text } from '@/lib/format';
import { useLoad, useRequestId, type Loaded } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { ActionButton, Badge, Button, Card, EmptyState, ErrorNote, Field, Form, LinkButton, Loading, Modal, Select, Table, Td, Th } from '@/app/ui';
import { AddPaymentMethod, CancelMembershipButton, subscriptionCredits, SubscriptionStatus } from './billing';
import { methodLabel } from './payment-method-label';
import { useMethodChoices, type MethodChoice } from './family-data';
import { StaffHoldActions } from './membership-holds';
import { PayBackNotice, SwitchPlanButton } from './membership-plan-change';
import { changedBy, membershipOutlook, StartDay, useFirstCharge } from './memberships';

const forSale = (plans: Plan[] | undefined) => (plans ?? []).filter((plan) => plan.active);

export function MembershipsTab({
  person,
  family,
  onChanged,
  startSelling = false,
}: {
  person: Person;
  family: Family | null | undefined;
  onChanged: () => void;
  /** Open with "Sell a plan" already up: the person page's overview links straight to it. */
  startSelling?: boolean;
}) {
  const { orgId, org, can } = useStaff();
  const path = { orgId, personId: person.id };
  const manage = can('billing.manage');
  const [selling, setSelling] = useState(startSelling);
  const [changing, setChanging] = useState<Subscription>();
  const [labelTick, setLabelTick] = useState(0);

  const subs = useLoad<Subscription[]>(() => api.GET('/v1/orgs/{orgId}/people/{personId}/subscriptions', { params: { path } }), [orgId, person.id]);
  const methods = useMethodChoices(person.id, family, labelTick);
  const { choices } = methods;
  const plans = useLoad<Plan[]>(() => api.GET('/v1/orgs/{orgId}/plans', { params: { path: { orgId } } }), [orgId]);
  // Whether to offer "Add bank account" comes from the provider's capabilities, which only staff who may configure payments can read.
  const askProviders = manage && can('payments.configure') && !!org.paymentProvider && org.paymentProvider !== 'fake';
  const providers = useLoad<ProviderInfo[]>(
    askProviders ? () => api.GET('/v1/orgs/{orgId}/payment-providers', { params: { path: { orgId } } }) : null,
    [orgId, askProviders],
  );
  const bankDebit = providers.data?.find((p) => p.id === org.paymentProvider)?.capabilities.methods.includes('bank_debit') ?? false;
  const reloadAll = () => {
    subs.reload();
    onChanged();
  };
  const sellable = forSale(plans.data);

  return (
    <div className="space-y-6">
      <Card
        title="Memberships and packs"
        actions={
          manage && (
            <Button small onClick={() => setSelling(true)}>
              Sell a plan
            </Button>
          )
        }
      >
        <ErrorNote>{subs.error}</ErrorNote>
        {manage && subs.data?.map((sub) => <PayBackNotice key={sub.id} orgId={orgId} sub={sub} onChanged={reloadAll} />)}
        {!subs.data && !subs.error && <Loading />}
        {subs.data?.length === 0 && (
          <EmptyState title="No memberships yet">
            {manage ? 'Use “Sell a plan” to start a membership or sell a class pack.' : 'Nothing has been sold to this person.'}
          </EmptyState>
        )}
        {subs.data && subs.data.length > 0 && (
          <Table
            caption="Memberships and packs"
            head={
              <>
                <Th>Plan</Th>
                <Th>Status</Th>
                <Th>Credits</Th>
                <Th>Renews / expires</Th>
                <Th>Actions</Th>
              </>
            }
          >
            {subs.data.map((sub) => (
              <SubscriptionRow key={sub.id} sub={sub}>
                {manage && sub.status !== 'canceled' && sub.status !== 'expired' && (
                  <SubscriptionActions sub={sub} plans={sellable} methods={choices} onChanged={reloadAll} onChangeMethod={() => setChanging(sub)} />
                )}
              </SubscriptionRow>
            ))}
          </Table>
        )}
      </Card>

      <PaymentMethodsCard person={person} methods={methods} manage={manage} bankDebit={bankDebit} onAdded={() => setLabelTick((t) => t + 1)} />

      {selling && (
        <SellDialog
          person={person}
          plans={plans}
          methods={choices}
          onClose={() => (setSelling(false), reloadAll())}
          onAttempted={reloadAll}
          onSold={() => {
            setSelling(false);
            reloadAll();
          }}
        />
      )}

      {changing && (
        <ChangeMethodDialog
          sub={changing}
          person={person}
          methods={choices}
          onClose={() => setChanging(undefined)}
          onDone={() => {
            setChanging(undefined);
            reloadAll();
          }}
        />
      )}
    </div>
  );
}

function SubscriptionRow({ sub, children }: { sub: Subscription; children: ReactNode }) {
  return (
    <tr>
      <Td>
        <span className="font-medium">{sub.planName}</span>
        <span className="block text-xs text-muted">
          {formatMoney(sub.priceAmount, sub.currency)} · started {formatDate(sub.startedAt, sub.timezone)}
          {sub.paidBy && ` · charged to ${sub.paidBy.name}`}
        </span>
        {sub.planChange && (
          <span className="block text-xs text-muted">
            Changed from {sub.planChange.fromPlanName} on {formatDate(sub.planChange.at, sub.timezone)} by {changedBy(sub.planChange)}
            {sub.planChange.byMember && ' (member)'}
          </span>
        )}
      </Td>
      <Td>
        <SubscriptionStatus subscription={sub} />
      </Td>
      <Td>{subscriptionCredits(sub)}</Td>
      <Td>
        {membershipOutlook(sub).map((line) => (
          <span key={line} className="block">
            {line}
          </span>
        ))}
      </Td>
      <Td>{children}</Td>
    </tr>
  );
}

/** What staff can do with a membership that has not ended. */
function SubscriptionActions({
  sub,
  plans,
  methods,
  onChanged,
  onChangeMethod,
}: {
  sub: Subscription;
  plans: Plan[];
  methods: MethodChoice[];
  onChanged: () => void;
  onChangeMethod: () => void;
}) {
  const { orgId } = useStaff();
  const path = { orgId, subscriptionId: sub.id };
  const cancel = (atPeriodEnd: boolean): ComponentProps<typeof CancelMembershipButton>['onCancel'] => async (reason) => {
    const result = await api.POST('/v1/orgs/{orgId}/subscriptions/{subscriptionId}/cancel', { params: { path }, body: { atPeriodEnd, reason } });
    const message = failure(result, 'Could not cancel the membership');
    if (message) return message;
    onChanged();
  };
  return (
    <span className="flex flex-wrap gap-2">
      <StaffHoldActions orgId={orgId} sub={sub} onChanged={onChanged} />
      <SwitchPlanButton orgId={orgId} sub={sub} plans={plans} methods={methods} onChanged={onChanged} />
      {sub.kind === 'recurring' && !sub.cancelAtPeriodEnd && (
        <CancelMembershipButton
          confirm={{
            title: 'Cancel at period end?',
            body: `${sub.planName} stays active until ${sub.currentPeriodEnd ? formatDate(sub.currentPeriodEnd, sub.timezone) : 'the end of the period'} and is not charged again. You can resume it before then.`,
            action: 'Cancel at period end',
          }}
          onCancel={cancel(true)}
        >
          Cancel at period end
        </CancelMembershipButton>
      )}
      {sub.cancelAtPeriodEnd && (
        <ActionButton
          onAction={async () => {
            const result = await api.POST('/v1/orgs/{orgId}/subscriptions/{subscriptionId}/resume', { params: { path } });
            const message = failure(result, 'Could not resume the membership');
            if (message) return message;
            onChanged();
          }}
        >
          Resume
        </ActionButton>
      )}
      <CancelMembershipButton
        variant="danger"
        confirm={{
          title: 'Cancel immediately?',
          body: `${sub.planName} ends now: access stops straight away and unpaid invoices are voided. Nothing is refunded automatically.`,
          action: 'Cancel now',
        }}
        onCancel={cancel(false)}
      >
        Cancel now
      </CancelMembershipButton>
      {sub.kind === 'recurring' && (
        <Button small variant="secondary" onClick={onChangeMethod}>
          Change payment method
        </Button>
      )}
    </span>
  );
}

function PaymentMethodsCard({
  person,
  methods: { own: methods, payer, labels, error },
  manage,
  bankDebit,
  onAdded,
}: {
  person: Person;
  methods: ReturnType<typeof useMethodChoices>;
  manage: boolean;
  bankDebit: boolean;
  onAdded: () => void;
}) {
  const { orgId, org } = useStaff();
  const path = { orgId, personId: person.id };
  return (
    <Card title="Payment methods">
      <ErrorNote>{error}</ErrorNote>
      {!methods.data && !methods.error && <Loading />}
      {methods.data?.length === 0 && <p className="mb-4 text-sm text-muted">No payment method is saved for this person.</p>}
      {methods.data && methods.data.length > 0 && (
        <ul className="mb-4 divide-y divide-border">
          {methods.data.map((method) => (
            <li key={method.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
              <span>
                {methodLabel(method, labels)} {method.isDefault && <Badge>Default</Badge>}
              </span>
              {manage && (
                <ActionButton
                  variant="danger"
                  confirm={{
                    title: 'Remove payment method?',
                    body: `Remove “${methodLabel(method, labels)}” from ${person.firstName}’s profile?`,
                    action: 'Remove',
                  }}
                  onAction={async () => {
                    const result = await api.DELETE('/v1/orgs/{orgId}/people/{personId}/payment-methods/{methodId}', {
                      params: { path: { ...path, methodId: method.id } },
                    });
                    const message = failure(result, 'Could not remove the payment method');
                    if (message) return message;
                    methods.reload();
                  }}
                >
                  Remove
                </ActionButton>
              )}
            </li>
          ))}
        </ul>
      )}
      {payer && (
        <p className="mb-4 text-sm text-muted">
          <Link href={`/people/${payer.personId}?tab=memberships`} className="text-brand-ink underline">
            {fullName(payer)}
          </Link>{' '}
          pays for the family. Their saved methods can be used for {person.firstName} too.
        </p>
      )}
      {manage && (
        <AddPaymentMethod
          provider={org.paymentProvider}
          staff
          bankDebit={bankDebit}
          methods={methods.data}
          onSynced={methods.set}
          setup={(body) => api.POST('/v1/orgs/{orgId}/people/{personId}/payment-methods/setup', { params: { path }, body })}
          sync={() => api.POST('/v1/orgs/{orgId}/people/{personId}/payment-methods/sync', { params: { path } })}
          attach={(body) => api.POST('/v1/orgs/{orgId}/people/{personId}/payment-methods', { params: { path }, body })}
          onAdded={onAdded}
        />
      )}
    </Card>
  );
}

function ChangeMethodDialog({ sub, person, methods, onClose, onDone }: { sub: Subscription; person: Person; methods: MethodChoice[]; onClose: () => void; onDone: () => void }) {
  const { orgId } = useStaff();
  return (
    <Modal title="Change payment method" onClose={onClose}>
      {methods.length === 0 ? (
        <div className="space-y-4">
          <p className="text-sm">Save a payment method for {person.firstName} first, then choose it here.</p>
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
        </div>
      ) : (
        <Form
          submit="Use this method"
          onCancel={onClose}
          onSubmit={async (form) => {
            const result = await api.PUT('/v1/orgs/{orgId}/subscriptions/{subscriptionId}/payment-method', {
              params: { path: { orgId, subscriptionId: sub.id } },
              body: { paymentMethodId: String(form.get('paymentMethodId')) },
            });
            const message = failure(result, 'Could not change the payment method');
            if (message) return message;
            onDone();
          }}
        >
          <p className="text-sm text-muted">
            Future charges for {sub.planName} go to the method you choose. If an invoice is overdue it is retried on the new method straight away.
          </p>
          <Select label="Payment method" name="paymentMethodId" defaultValue={sub.paymentMethodId ?? undefined}>
            {methods.map((method) => (
              <option key={method.id} value={method.id}>
                {method.label}
              </option>
            ))}
          </Select>
        </Form>
      )}
    </Modal>
  );
}

function SellDialog({
  person,
  plans,
  methods,
  onClose,
  onSold,
  onAttempted,
}: {
  person: Person;
  plans: Loaded<Plan[]>;
  methods: MethodChoice[];
  onClose: () => void;
  onSold: () => void;
  onAttempted: () => void;
}) {
  const sellable = forSale(plans.data);
  return (
    <Modal title={`Sell a plan to ${person.firstName}`} onClose={onClose}>
      {plans.error && <ErrorNote>{plans.error}</ErrorNote>}
      {!plans.data && !plans.error && <Loading />}
      {plans.data && sellable.length === 0 && (
        <EmptyState title="No plans for sale" action={<LinkButton href="/plans" variant="primary">Go to plans</LinkButton>}>
          Create a membership plan or class pack first.
        </EmptyState>
      )}
      {sellable.length > 0 && <SellForm plans={sellable} methods={methods} personId={person.id} onCancel={onClose} onAttempted={onAttempted} onSold={onSold} />}
    </Modal>
  );
}

function SellForm({
  plans,
  methods,
  personId,
  onCancel,
  onSold,
  onAttempted,
}: {
  plans: Plan[];
  methods: MethodChoice[];
  personId: string;
  onCancel: () => void;
  onSold: () => void;
  onAttempted: () => void;
}) {
  const { orgId } = useStaff();
  const [planId, setPlanId] = useState(plans[0]!.id);
  const [payment, setPayment] = useState('manual');
  const request = useRequestId();
  const plan = plans.find((x) => x.id === planId) ?? plans[0]!;
  const [startsOn, setStartsOn] = useState('');
  const charge = useFirstCharge(orgId, plan, startsOn, false);
  return (
    <Form
      submit={charge.data ? `Sell for ${formatMoney(charge.data.amount, plan.currency)}` : 'Sell'}
      disabled={charge.loading || !charge.data}
      busy="Selling…"
      onCancel={onCancel}
      onSubmit={async (form) => {
        const note = text(form, 'note');
        const result = await api.POST('/v1/orgs/{orgId}/people/{personId}/subscriptions', {
          params: { path: { orgId, personId } },
          body: {
            requestId: request.idFor(),
            planId,
            ...(plan.kind === 'recurring' && startsOn ? { startsOn } : {}),
            payment: payment === 'manual' ? { type: 'manual', ...(note ? { note } : {}) } : { type: 'method', paymentMethodId: payment },
          },
        });
        request.settle(result);
        const message = failure(result, 'Could not sell the plan');
        if (message) {
          // A declined charge leaves a canceled record behind; show it.
          onAttempted();
          return message;
        }
        onSold();
      }}
    >
      <Select label="Plan" value={planId} onChange={(event) => setPlanId(event.target.value)} hint={planHint(plan)}>
        {plans.map((x) => (
          <option key={x.id} value={x.id}>
            {x.name} · {formatMoney(x.totalAmount, x.currency)}
          </option>
        ))}
      </Select>
      <StartDay plan={plan} charge={charge} value={startsOn} onChange={setStartsOn} />
      <Select
        label="Payment"
        value={payment}
        onChange={(event) => setPayment(event.target.value)}
        hint={
          payment === 'manual'
            ? 'You have taken the money yourself; OpenJim records it as paid.'
            : plan.kind === 'recurring'
              ? 'Charged now, and again at each renewal.'
              : 'Charged now.'
        }
      >
        <option value="manual">Paid outside OpenJim (cash/transfer)</option>
        {methods.map((method) => (
          <option key={method.id} value={method.id}>
            {method.label}
          </option>
        ))}
      </Select>
      {payment === 'manual' && <Field label="Note (optional)" name="note" maxLength={200} placeholder="e.g. cash" />}
      {methods.length === 0 && <p className="text-xs text-muted">To charge a card instead, save a payment method for this person first.</p>}
    </Form>
  );
}
