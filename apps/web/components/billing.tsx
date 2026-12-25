'use client';

import { CANCEL_REASONS, type CancelReason } from '@openjim/contracts/reports';
import Link from 'next/link';
import { useEffect, useRef, useState, type ComponentProps } from 'react';
import { api, failure, type ApiResult, type Invoice, type InvoiceDetail, type Payment, type PaymentMethod, type Subscription } from '@/lib/api';
import { formatDateTime, formatMoney, minorToInput, moneyHint, parseMoney, taxLabel, text } from '@/lib/format';
import { useLoad, useRequestId, type Loaded } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { ActionButton, Badge, Button, ErrorNote, Field, Form, Loading, Modal, Notice, Select, Table, Td, Th, type Tone } from '@/app/ui';
import { SquareCardForm } from './square-card';

// Test payment methods -------------------------------------------------------

/** The method ids the development-only `fake` provider understands. */
export const TEST_METHODS = [
  { id: 'pm_fake_ok', label: 'Test card: always succeeds' },
  { id: 'pm_fake_decline', label: 'Test card: always declined' },
  { id: 'pm_fake_insufficient_funds', label: 'Test card: insufficient funds' },
  { id: 'pm_fake_expired', label: 'Test card: expired' },
  { id: 'pm_fake_pending', label: 'Test bank debit: payment stays pending' },
] as const;

/**
 * The API does not say which test method a stored method is (every one reads
 * "Fake •••• 4242"), so this browser remembers the label of the ones it saved.
 * Display only; never used for real providers.
 */
const TEST_LABELS_KEY = 'openjim.testMethodLabels';

function readTestLabels(): Record<string, string> {
  try {
    return JSON.parse(window.localStorage.getItem(TEST_LABELS_KEY) ?? '{}') as Record<string, string>;
  } catch {
    return {};
  }
}

function rememberTestLabel(methodId: string, label: string) {
  try {
    window.localStorage.setItem(TEST_LABELS_KEY, JSON.stringify({ ...readTestLabels(), [methodId]: label }));
  } catch {
    // Storage can be unavailable (private mode); the generic label is shown instead.
  }
}

/** Pass a value that changes after a method is saved to read the labels again. */
export function useTestLabels(refresh: unknown = 0): Record<string, string> {
  const [labels, setLabels] = useState<Record<string, string>>({});
  useEffect(() => setLabels(readTestLabels()), [refresh]);
  return labels;
}

export function methodLabel(method: Pick<PaymentMethod, 'id' | 'kind' | 'brand' | 'last4'> & { provider?: string }, testLabels: Record<string, string> = {}): string {
  const known = method.provider === 'fake' ? testLabels[method.id] : undefined;
  if (known) return known;
  const kind = method.kind === 'bank_debit' ? 'bank account' : method.kind;
  const name = [method.brand, kind].filter(Boolean).join(' ');
  return method.last4 ? `${name} ending ${method.last4}` : name;
}

// Provider-hosted forms ------------------------------------------------------

type SetupKind = 'card' | 'bank_debit';
type SetupResult = { provider: string; data: Record<string, string> };

/** Method ids the person had before leaving for the provider's form, kept for this browser tab only. */
const SETUP_BEFORE_KEY = 'openjim.methodsBeforeSetup';

/** This page's address, to come back to: same path and query (e.g. the open tab), minus any earlier `setup` result. */
export function setupReturnUrl(): string {
  const url = new URL(window.location.href);
  url.searchParams.delete('setup');
  return url.toString();
}

/** Take the `setup` result a provider-hosted form appended to this page's address, and remove it from the address bar. */
function takeSetupResult(): 'done' | 'canceled' | undefined {
  const url = new URL(window.location.href);
  const value = url.searchParams.get('setup');
  if (value === null) return undefined;
  url.searchParams.delete('setup');
  window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
  return value === 'done' ? 'done' : value === 'canceled' ? 'canceled' : undefined;
}

/** A provider-hosted form is only ever opened over https; anything else (javascript:, data:, http:…) is refused. */
export function hostedFormUrl(value: string | undefined): URL | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' ? url : undefined;
  } catch {
    return undefined;
  }
}

/** Members save their own. They cannot read which provider the gym uses, so the form asks the API. */
export function AddMyPaymentMethod({ orgId, methods, onAdded }: { orgId: string; methods: Loaded<PaymentMethod[]>; onAdded: () => void }) {
  const params = { path: { orgId } };
  return (
    <AddPaymentMethod
      provider={undefined}
      methods={methods.data}
      onSynced={methods.set}
      setup={(body) => api.POST('/v1/my/orgs/{orgId}/payment-methods/setup', { params, body })}
      sync={() => api.POST('/v1/my/orgs/{orgId}/payment-methods/sync', { params })}
      attach={(body) => api.POST('/v1/my/orgs/{orgId}/payment-methods', { params, body })}
      onAdded={onAdded}
    />
  );
}

/**
 * Save a payment method. This app never collects card numbers.
 *
 * What happens is decided by the API's answer to "setup": when it carries
 * `data.url` the provider hosts the whole form, so the browser goes there and
 * the provider sends the person back to this page with `setup=done` or
 * `setup=canceled`. Square's card fields open inside this page. The
 * development-only `fake` provider shows a picker of test methods instead.
 */
export function AddPaymentMethod({
  provider,
  bankDebit = false,
  staff = false,
  methods,
  setup,
  attach,
  sync,
  onSynced,
  onAdded,
}: {
  /** The org's provider when the caller knows it; undefined makes the component ask the API (members cannot read the org's settings). */
  provider: string | null | undefined;
  /** Offer "Add bank account" too: the provider's capabilities list bank_debit. */
  bankDebit?: boolean;
  /** Someone at the gym is adding it for the person. */
  staff?: boolean;
  /** The methods currently listed, to tell afterwards whether the hosted form added one. */
  methods: PaymentMethod[] | undefined;
  setup: (body: { kind: SetupKind; returnUrl?: string }) => Promise<ApiResult<SetupResult>>;
  attach: (entered: { providerMethodId: string } | { token: string }) => Promise<ApiResult<PaymentMethod>>;
  /** Import what the provider saved; resolves to the person's methods. */
  sync: () => Promise<ApiResult<PaymentMethod[]>>;
  /** Receives the person's methods as the provider now has them, after coming back from its form. */
  onSynced: (methods: PaymentMethod[]) => void;
  onAdded: () => void;
}) {
  const [discovered, setDiscovered] = useState<string>();
  const [saved, setSaved] = useState<string>();
  const [returned, setReturned] = useState<{ tone: 'info' | 'success'; text: string } | { error: string } | 'syncing'>();
  const [square, setSquare] = useState<Record<string, string>>();
  const resolved = provider ?? discovered;

  const latest = useRef({ sync, onSynced, methods });
  latest.current = { sync, onSynced, methods };

  // Back from a provider-hosted form: the address carries how it ended.
  useEffect(() => {
    const outcome = takeSetupResult();
    if (!outcome) return;
    if (outcome === 'canceled') {
      setReturned({ tone: 'info', text: 'Adding a payment method was canceled. Nothing was saved.' });
      return;
    }
    setReturned('syncing');
    let before: string[] | undefined;
    try {
      const stored = window.sessionStorage.getItem(SETUP_BEFORE_KEY);
      window.sessionStorage.removeItem(SETUP_BEFORE_KEY);
      if (stored) before = JSON.parse(stored) as string[];
    } catch {
      // No snapshot: fall back to what the list shows now.
    }
    latest.current
      .sync()
      .then((result) => {
        const message = failure(result, 'Could not check with the payment provider for the new payment method');
        if (message) return setReturned({ error: message });
        const known = new Set(before ?? (latest.current.methods ?? []).map((m) => m.id));
        const now = result.data ?? [];
        const grew = now.some((m) => !known.has(m.id));
        setReturned(grew ? { tone: 'success', text: 'Payment method saved.' } : { tone: 'info', text: 'No new payment method was saved.' });
        latest.current.onSynced(now);
      })
      .catch(() => setReturned({ error: 'Could not reach the server to check for the new payment method. Reload the page to try again.' }));
  }, []);

  const outcome =
    returned === 'syncing' ? (
      <p role="status" className="text-sm text-muted">
        Checking with the payment provider…
      </p>
    ) : returned && 'error' in returned ? (
      <ErrorNote>{returned.error}</ErrorNote>
    ) : returned ? (
      <div role="status">
        <Notice tone={returned.tone}>{returned.text}</Notice>
      </div>
    ) : null;

  /** Ask the API how to add a method, then follow its answer. */
  async function start(kind: SetupKind): Promise<string | undefined> {
    setSaved(undefined);
    const result = await setup({ kind, returnUrl: setupReturnUrl() });
    const message = failure(result, 'Could not start saving a payment method');
    if (message) return message;
    const answer = result.data;
    if (answer?.data?.url !== undefined) {
      const url = hostedFormUrl(answer.data.url);
      if (!url) return 'The payment provider returned an address this app will not open (only secure https pages are allowed). Nothing was saved.';
      try {
        window.sessionStorage.setItem(SETUP_BEFORE_KEY, JSON.stringify((methods ?? []).map((m) => m.id)));
      } catch {
        // Without storage the result is judged against the list as it is on return.
      }
      window.location.assign(url.href);
      // Keep the button busy until the browser has left the page.
      await new Promise((resolve) => setTimeout(resolve, 10_000));
      return undefined;
    }
    if (answer?.provider === 'fake') {
      setDiscovered('fake');
      return undefined;
    }
    if (answer?.provider === 'square') {
      setSquare(answer.data);
      return undefined;
    }
    return `The “${answer?.provider ?? 'unknown'}” payment provider did not offer a hosted form, so a payment method cannot be added from this app.`;
  }

  if (provider === null) {
    return <Notice>This gym has no payment provider set up, so payment methods cannot be saved. Payments taken outside OpenJim still work.</Notice>;
  }

  const savedNote = saved && (
    <p role="status" className="text-sm font-medium text-success">
      Saved “{saved}”.
    </p>
  );

  if (square) {
    return (
      <SquareCardForm
        config={square}
        staff={staff}
        onCancel={() => setSquare(undefined)}
        onToken={async (token) => {
          const attached = await attach({ token });
          const message = failure(attached, 'Could not save the card');
          if (message) return message;
          setSquare(undefined);
          if (attached.data) setSaved(methodLabel(attached.data));
          onAdded();
          return undefined;
        }}
      />
    );
  }

  if (resolved !== 'fake') {
    return (
      <div className="space-y-3">
        {outcome}
        <div className="flex flex-wrap items-start gap-2">
          <ActionButton small={false} busy={resolved && resolved !== 'square' ? 'Opening the secure form…' : 'Checking…'} onAction={() => start('card')}>
            {resolved ? 'Add card' : 'Add a payment method'}
          </ActionButton>
          {resolved && bankDebit && (
            <ActionButton small={false} busy="Opening the secure form…" onAction={() => start('bank_debit')}>
              Add bank account
            </ActionButton>
          )}
        </div>
        {savedNote}
        {resolved && resolved !== 'square' && (
          <p className="text-xs text-muted">
            The details are entered on the payment provider’s own secure page, not in OpenJim. You come back here afterwards.
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {outcome}
      <Notice tone="warning">
        <strong>Test payment method.</strong> This gym uses the development-only fake provider. No real card is involved and no money moves.
      </Notice>
      <Form
        submit="Save test payment method"
        className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end"
        inline
        onSubmit={async (form) => {
          setSaved(undefined);
          const id = String(form.get('providerMethodId'));
          const started = await setup({ kind: 'card' });
          const startError = failure(started, 'Could not start saving a payment method');
          if (startError) return startError;
          const attached = await attach({ providerMethodId: id });
          const attachError = failure(attached, 'Could not save the payment method');
          if (attachError) return attachError;
          const label = TEST_METHODS.find((m) => m.id === id)?.label ?? id;
          if (attached.data) rememberTestLabel(attached.data.id, label);
          setSaved(label);
          onAdded();
        }}
      >
        <Select label="Test payment method" name="providerMethodId" defaultValue={TEST_METHODS[0].id}>
          {TEST_METHODS.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
        </Select>
      </Form>
      {savedNote}
    </div>
  );
}

// Badges ---------------------------------------------------------------------

const invoiceTones: Record<Invoice['status'], Tone> = { open: 'warn', paid: 'good', void: 'neutral', uncollectible: 'bad' };
const invoiceLabels: Record<Invoice['status'], string> = { open: 'Open', paid: 'Paid', void: 'Void', uncollectible: 'Uncollectible' };

export function InvoiceStatus({ invoice }: { invoice: Pick<Invoice, 'status' | 'attemptCount' | 'collectOnRenewal'> }) {
  return (
    <span className="inline-flex flex-wrap gap-1">
      <Badge tone={invoiceTones[invoice.status]}>{invoiceLabels[invoice.status]}</Badge>
      {invoice.status === 'open' && invoice.collectOnRenewal && <Badge tone="info">On account</Badge>}
      {invoice.status === 'open' && invoice.attemptCount > 0 && <Badge tone="bad">Payment failed</Badge>}
    </span>
  );
}

const subscriptionTones: Record<Subscription['status'], Tone> = { active: 'good', past_due: 'bad', canceled: 'neutral', expired: 'neutral' };
const subscriptionLabels: Record<Subscription['status'], string> = { active: 'Active', past_due: 'Past due', canceled: 'Canceled', expired: 'Expired' };

export function SubscriptionStatus({ subscription }: { subscription: Pick<Subscription, 'status' | 'cancelAtPeriodEnd' | 'hold' | 'startedAt'> }) {
  return (
    <span className="inline-flex flex-wrap gap-1">
      <Badge tone={subscriptionTones[subscription.status]}>{subscriptionLabels[subscription.status]}</Badge>
      {subscription.status === 'active' && new Date(subscription.startedAt) > new Date() && <Badge tone="info">Not started</Badge>}
      {subscription.hold?.status === 'active' && <Badge tone="info">On hold</Badge>}
      {subscription.hold?.status === 'requested' && <Badge tone="warn">Hold asked for</Badge>}
      {subscription.cancelAtPeriodEnd && subscription.status !== 'canceled' && <Badge tone="warn">Ends at period end</Badge>}
    </span>
  );
}

const paymentTones: Record<Payment['status'], Tone> = { succeeded: 'good', pending: 'warn', failed: 'bad' };

export function PaymentStatus({ payment }: { payment: Payment }) {
  const refunded = payment.refundedAmount > 0;
  return (
    <span className="inline-flex flex-wrap gap-1">
      <Badge tone={paymentTones[payment.status]}>{payment.status === 'succeeded' ? 'Succeeded' : payment.status === 'pending' ? 'Pending' : 'Failed'}</Badge>
      {refunded && <Badge tone="info">{payment.refundedAmount >= payment.amount ? 'Refunded' : 'Partly refunded'}</Badge>}
    </span>
  );
}

export const providerName = (provider: string) =>
  provider === 'manual' ? 'Outside OpenJim' : provider === 'fake' ? 'Fake provider (test)' : provider.charAt(0).toUpperCase() + provider.slice(1);

const TENDERS = { cash: 'Cash', terminal: 'Card terminal', reader: 'Card reader' };
export const paidThrough = (payment: Payment) => (payment.tender ? TENDERS[payment.tender] : providerName(payment.provider));

/** Whom an invoice is for, as a link where the viewer may follow it. */
export function InvoicePerson({ personId, names }: { personId: string | null; names: Map<string, string> }) {
  const { can } = useStaff();
  if (!personId) return <span className="text-muted">Walk-in</span>;
  if (!can('people.read')) return <span className="text-muted">Hidden</span>;
  return (
    <Link href={`/people/${personId}`} className="text-brand underline">
      {names.get(personId) ?? 'View person'}
    </Link>
  );
}

export function subscriptionCredits(sub: Subscription): string {
  if (sub.creditsRemaining === null) return 'Unlimited';
  return `${sub.creditsRemaining} left`;
}

// Staff invoice actions ------------------------------------------------------

function RefundForm({ orgId, payment, onDone }: { orgId: string; payment: Payment; onDone: () => void }) {
  const { timezone } = useStaff();
  const refundable = payment.amount - payment.refundedAmount;
  const request = useRequestId();
  return (
    <Form
      submit="Refund"
      busy="Refunding…"
      variant="danger"
      onSubmit={async (form) => {
        const amount = parseMoney(String(form.get('amount') ?? ''), payment.currency);
        if (amount === null || amount <= 0) return `Enter an amount greater than zero. ${moneyHint(payment.currency)}.`;
        if (amount > refundable) return `At most ${formatMoney(refundable, payment.currency)} of this payment can still be refunded.`;
        const reason = text(form, 'reason');
        const result = await api.POST('/v1/orgs/{orgId}/payments/{paymentId}/refund', {
          params: { path: { orgId, paymentId: payment.id } },
          body: { requestId: request.idFor(), amount, ...(reason ? { reason } : {}) },
        });
        request.settle(result);
        const message = failure(result, 'Could not refund the payment');
        if (message) return message;
        onDone();
      }}
    >
      <p className="text-sm text-muted">
        {paidThrough(payment)} payment of {formatMoney(payment.amount, payment.currency)} on {formatDateTime(payment.createdAt, timezone)}.{' '}
        {payment.refundedAmount > 0 && `${formatMoney(payment.refundedAmount, payment.currency)} already refunded. `}
        {payment.provider === 'manual' && 'This money was taken outside OpenJim, so the refund is only recorded here: hand the money back yourself.'}
      </p>
      <Field
        label={`Amount to refund (${payment.currency})`}
        name="amount"
        inputMode="decimal"
        required
        defaultValue={minorToInput(refundable, payment.currency)}
        hint={`Up to ${formatMoney(refundable, payment.currency)}`}
      />
      <Field label="Reason (optional)" name="reason" maxLength={200} />
    </Form>
  );
}

function RefundDialog({ orgId, invoiceId, onClose, onChanged }: { orgId: string; invoiceId: string; onClose: () => void; onChanged: () => void }) {
  const detail = useLoad<InvoiceDetail>(
    () => api.GET('/v1/orgs/{orgId}/invoices/{invoiceId}', { params: { path: { orgId, invoiceId } } }),
    [orgId, invoiceId],
  );
  const refundable = detail.data?.payments.filter((p) => p.status === 'succeeded' && p.refundedAmount < p.amount) ?? [];
  return (
    <Modal title="Refund" onClose={onClose}>
      {detail.error && <ErrorNote>{detail.error}</ErrorNote>}
      {!detail.data && !detail.error && <Loading />}
      {detail.data && refundable.length === 0 && (
        <div className="space-y-4">
          <p className="text-sm">There is no completed payment left to refund on this invoice.</p>
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
        </div>
      )}
      <div className="space-y-6">
        {refundable.map((payment) => (
          <RefundForm
            key={payment.id}
            orgId={orgId}
            payment={payment}
            onDone={() => {
              onChanged();
              onClose();
            }}
          />
        ))}
      </div>
    </Modal>
  );
}

/** What was sold, the tax in it and the total: the same on the staff and the member side. */
export function InvoiceBreakdown({ invoice }: { invoice: InvoiceDetail }) {
  const money = (amount: number) => formatMoney(amount, invoice.currency);
  const refunded = invoice.payments.reduce((sum, p) => sum + p.refundedAmount, 0);
  const refundedTax = invoice.payments.reduce((sum, p) => sum + p.refundedTaxAmount, 0);
  const totals: Array<[string, string]> = [
    ...(invoice.taxAmount !== 0
      ? ([
          ['Before tax', money(invoice.amount - invoice.taxAmount)],
          ['Tax', money(invoice.taxAmount)],
        ] as Array<[string, string]>)
      : []),
    ['Total', money(invoice.amount)],
    ...(refunded > 0 ? ([['Refunded', refundedTax > 0 ? `${money(refunded)}, including ${money(refundedTax)} tax` : money(refunded)]] as Array<[string, string]>) : []),
  ];
  return (
    <div className="space-y-4">
      <Table
        caption="Invoice lines"
        head={
          <>
            <Th>Description</Th>
            <Th>Quantity</Th>
            <Th>Price</Th>
            <Th>Tax</Th>
            <Th>Amount</Th>
          </>
        }
      >
        {invoice.lines.map((line) => (
          <tr key={line.id}>
            <Td>
              {line.description}
              {line.discountAmount > 0 && (
                <span className="block text-xs text-muted">
                  {money(line.discountAmount)} off{line.discountReason && `: ${line.discountReason}`}
                </span>
              )}
              {line.returnedQuantity > 0 && <span className="block text-xs text-muted">{line.returnedQuantity} returned</span>}
            </Td>
            <Td>{line.quantity}</Td>
            <Td>{money(line.unitAmount)}</Td>
            <Td>
              {line.tax ? (
                <>
                  {money(line.taxAmount)}
                  <span className="block text-xs text-muted">
                    {taxLabel(line.tax)}, {line.tax.inclusive ? 'in the price' : 'added'}
                  </span>
                </>
              ) : (
                'None'
              )}
            </Td>
            <Td>{money(line.amount)}</Td>
          </tr>
        ))}
      </Table>
      <dl aria-label="Totals" className="ml-auto max-w-xs space-y-1 text-sm">
        {totals.map(([term, value]) => (
          <div key={term} className={`flex justify-between gap-4 ${term === 'Total' ? 'font-semibold' : ''}`}>
            <dt>{term}</dt>
            <dd className="text-right">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/** A cancel button whose question also asks why, for the report on members who left. Not answering is fine. */
export function CancelMembershipButton({
  confirm,
  onCancel,
  ...props
}: Omit<ComponentProps<typeof ActionButton>, 'confirm' | 'onAction'> & {
  confirm: { title: string; body: string; action: string };
  onCancel: (reason: CancelReason | undefined) => Promise<string | undefined | void>;
}) {
  const [reason, setReason] = useState<CancelReason>();
  const body = (
    <div className="space-y-4">
      <p>{confirm.body}</p>
      <Select label="Reason (optional)" value={reason ?? ''} onChange={(e) => setReason((e.target.value || undefined) as CancelReason | undefined)}>
        <option value="">Not given</option>
        {Object.entries(CANCEL_REASONS).map(([key, label]) => (
          <option key={key} value={key}>
            {label}
          </option>
        ))}
      </Select>
    </div>
  );
  return <ActionButton {...props} confirm={{ ...confirm, body }} onAction={() => onCancel(reason)} />;
}

/** Mark paid, retry and refund: the same actions on the person page, the invoice list and the invoice page. */
export function InvoiceActions({ orgId, invoice, canManage, onChanged }: { orgId: string; invoice: Invoice | InvoiceDetail; canManage: boolean; onChanged: () => void }) {
  const [dialog, setDialog] = useState<'paid' | 'refund'>();
  const refundable = (invoice.status === 'paid' && invoice.amount > 0) || invoice.unexpectedAmount > 0;
  // Render nothing at all when there is nothing to do, so the table cell stays empty.
  if (!canManage || (invoice.status !== 'open' && !refundable)) return null;
  const path = { orgId, invoiceId: invoice.id };
  return (
    <span className="inline-flex flex-wrap items-start gap-2">
      {invoice.status === 'open' && (
        <>
          <Button small variant="secondary" onClick={() => setDialog('paid')}>
            Mark paid
          </Button>
          {(invoice.subscriptionId || invoice.collectOnRenewal) && (
            <ActionButton
              busy="Charging…"
              onAction={async () => {
                const result = await api.POST('/v1/orgs/{orgId}/invoices/{invoiceId}/retry', { params: { path } });
                const message = failure(result, 'Could not retry the charge');
                if (message) return message;
                onChanged();
                const after = result.data;
                if (after && after.status === 'open') {
                  const last = [...after.payments].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
                  if (last?.status === 'pending') return undefined;
                  return `The charge did not go through${last?.failureReason ? `: ${last.failureReason.replaceAll('_', ' ')}` : ''}.`;
                }
              }}
            >
              Retry charge
            </ActionButton>
          )}
        </>
      )}
      {refundable && (
        <Button small variant="danger" onClick={() => setDialog('refund')}>
          Refund
        </Button>
      )}
      {dialog === 'paid' && (
        <Modal title="Mark invoice paid" onClose={() => setDialog(undefined)}>
          <Form
            submit="Mark paid"
            onCancel={() => setDialog(undefined)}
            onSubmit={async (form) => {
              const note = text(form, 'note');
              const result = await api.POST('/v1/orgs/{orgId}/invoices/{invoiceId}/mark-paid', {
                params: { path },
                body: note ? { note } : {},
              });
              const message = failure(result, 'Could not mark the invoice paid');
              if (message) return message;
              setDialog(undefined);
              onChanged();
            }}
          >
            <p className="text-sm">
              Record that {formatMoney(invoice.amount, invoice.currency)} for “{invoice.description}” was paid outside OpenJim (cash or bank transfer). No card
              is charged.
            </p>
            <Field label="Note (optional)" name="note" maxLength={200} placeholder="e.g. cash at front desk" />
          </Form>
        </Modal>
      )}
      {dialog === 'refund' && <RefundDialog orgId={orgId} invoiceId={invoice.id} onClose={() => setDialog(undefined)} onChanged={onChanged} />}
    </span>
  );
}
