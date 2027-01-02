'use client';

import { Minus, Plus, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useMemo, useState, type ReactNode } from 'react';
import { api, failure, type Body, type Location, type Quote, type SaleDetail, type Till, type TillCustomer, type TillItem } from '@/lib/api';
import { methodLabel } from '@/components/payment-method-label';
import { DiscountForm, type Discount } from '@/components/retail';
import { formatDate, formatMoney, fullName } from '@/lib/format';
import { useLoad, usePoll, useRequestId } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { Avatar, Button, ErrorNote, Modal } from '../../ui';

type Payment = Body<'/v1/orgs/{orgId}/sales', 'post'>['payment'];
export interface Line {
  item: TillItem;
  quantity: number;
  discount?: Discount;
}

type CartBody = Body<'/v1/orgs/{orgId}/till/quote', 'post'>;

/** What the cart costs, as the server works it out. `current` is false while the price shown is of an earlier cart. */
function useQuote(cart: CartBody) {
  const { orgId } = useStaff();
  const some = cart.lines.length > 0;
  const key = JSON.stringify([cart.lines, cart.discount]);
  const quoted = useLoad<{ key: string; quote: Quote }>(
    some
      ? async () => {
          const { data, ...rest } = await api.POST('/v1/orgs/{orgId}/till/quote', { params: { path: { orgId } }, body: cart });
          return { ...rest, data: data && { key, quote: data } };
        }
      : null,
    [orgId, key],
  );
  return { quote: some ? quoted.data?.quote : undefined, current: quoted.data?.key === key && !quoted.loading && !quoted.error, error: quoted.error, reload: quoted.reload };
}

/**
 * The ways to pay for the cart, the likeliest first: that one gets the big button and says what a tap does.
 * `total` is the amount as it is shown.
 */
function paymentOptions({
  quote,
  total,
  customer,
  readers,
  timezone,
}: {
  quote: Quote;
  total: string;
  customer: TillCustomer | undefined;
  readers: Till['readers'];
  timezone: string | undefined;
}): Array<{ key: string; main: string; label: string; payment: Payment }> {
  const stored = customer?.paymentMethods ?? [];
  const charging = (m: TillCustomer['paymentMethods'][number]) => {
    const name = m.owner ? `${methodLabel(m)}, of ${m.owner}` : methodLabel(m);
    return { key: m.id, main: `Charge ${total} to ${name}`, label: `Charge ${name}`, payment: { type: 'method' as const, paymentMethodId: m.id } };
  };
  return quote.amount === 0
    ? [{ key: 'free', main: 'Hand over, nothing to pay', label: '', payment: { type: 'cash' } }]
    : [
        ...stored.filter((m) => !m.owner).map(charging),
        ...readers.map((r) => ({
          key: r.id,
          main: `Take ${total} on ${r.name}`,
          label: `Card reader: ${r.name}`,
          payment: { type: 'reader' as const, readerId: r.id },
        })),
        { key: 'cash', main: `Take ${total} in cash`, label: 'Cash', payment: { type: 'cash' as const } },
        { key: 'terminal', main: '', label: 'Paid on a card terminal', payment: { type: 'terminal' as const } },
        // Someone else's money is never what a tap on the big button takes.
        ...stored.filter((m) => m.owner).map(charging),
        ...(customer?.nextRenewal
          ? [{ key: 'account', main: '', label: `On account, with the renewal on ${formatDate(customer.nextRenewal, timezone)}${customer.renewalPaidBy ? `, paid by ${customer.renewalPaidBy}` : ''}`, payment: { type: 'account' as const } }]
          : []),
      ];
}

export function Cart({
  location,
  readers,
  lines,
  setLines,
  discount,
  setDiscount,
  customer,
  setCustomer,
  setLocked,
  onClear,
  onSold,
  onRefused,
}: {
  location: Location;
  readers: Till['readers'];
  lines: Line[];
  setLines: (lines: Line[]) => void;
  discount: Discount | undefined;
  setDiscount: (discount: Discount | undefined) => void;
  customer: TillCustomer | undefined;
  setCustomer: (customer: TillCustomer | undefined) => void;
  setLocked: (locked: boolean) => void;
  onClear: () => void;
  onSold: (sale: SaleDetail) => void;
  onRefused: () => void;
}) {
  const { orgId, timezone } = useStaff();
  const [editing, setEditing] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  /** A payment whose answer never came. Only the same request can tell how it went. */
  const [unsure, setUnsure] = useState<Payment>();
  const request = useRequestId();

  const cart = useMemo(
    () => ({
      locationId: location.id,
      personId: customer?.id ?? null,
      lines: lines.map((l) => ({ variantId: l.item.variantId, quantity: l.quantity, ...(l.discount ? { discount: l.discount } : {}) })),
      ...(discount ? { discount } : {}),
    }),
    [location.id, customer, lines, discount],
  );
  const quoted = useQuote(cart);
  const { quote, current } = quoted;
  const enough = quote?.lines.every((l) => l.onlyLeft === null) ?? false;

  async function sell(payment: Payment) {
    if (!quote || busy) return;
    setBusy(true);
    setLocked(true);
    setError(undefined);
    let sure = false;
    try {
      const result = await api.POST('/v1/orgs/{orgId}/sales', {
        params: { path: { orgId } },
        body: { ...cart, requestId: request.idFor(), payment, expectedAmount: quote.amount },
      });
      sure = request.settle(result);
      setError(failure(result, 'Could not sell this'));
      if (result.data) onSold(result.data);
      else if (sure) {
        quoted.reload();
        onRefused();
      }
    } catch {
      setError('The server did not answer.');
    }
    setBusy(false);
    setUnsure(sure ? undefined : payment);
    setLocked(!sure);
  }

  const change = (variantId: string, next: Partial<Line>) =>
    setLines(lines.flatMap((l) => (l.item.variantId !== variantId ? [l] : (next.quantity ?? l.quantity) < 1 ? [] : [{ ...l, ...next }])));

  if (unsure) return <NotSure error={error} busy={busy} onCheck={() => void sell(unsure)} />;

  const money = (amount: number) => formatMoney(amount, quote?.currency ?? lines[0]!.item.currency);
  const total = quote ? money(quote.amount) : '';
  const options = quote ? paymentOptions({ quote, total, customer, readers, timezone }) : [];
  const [first, ...others] = options;
  const ready = current && enough && !busy;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-display text-lg">Cart</h2>
        {(lines.length > 0 || customer) && (
          <Button small variant="ghost" disabled={busy} onClick={() => (request.startOver(), onClear())}>
            Clear
          </Button>
        )}
      </div>

      <CustomerPicker location={location} customer={customer} disabled={busy} onChange={setCustomer} />

      {lines.length === 0 ? (
        <p className="text-sm text-muted">Tap a product to add it.</p>
      ) : (
        <Lines lines={lines} quote={quote} money={money} disabled={busy} current={current} onChange={change} onDiscount={setEditing} />
      )}

      {quote && (
        <>
          <dl aria-label="Totals" className="space-y-1 text-sm">
            {quote.discountAmount > 0 && <Total term="Discounts" value={`−${money(quote.discountAmount)}`} />}
            {quote.taxAmount > 0 && <Total term="Tax" value={money(quote.taxAmount)} />}
            <div className="font-display flex justify-between gap-4 text-2xl tabular-nums">
              <dt>Total</dt>
              <dd>{total}</dd>
            </div>
          </dl>
          <Button small variant="ghost" disabled={busy || !current} onClick={() => setEditing('sale')}>
            {discount ? `${money(discount.amount)} off the sale: ${discount.reason}` : 'Discount on the whole sale'}
          </Button>
        </>
      )}
      <ErrorNote>{error ?? quoted.error}</ErrorNote>
      {quoted.error && lines.length > 0 && (
        <div className="flex flex-wrap gap-2">
          <Button small variant="secondary" onClick={quoted.reload}>
            Try again
          </Button>
          {(discount || lines.some((l) => l.discount)) && (
            <Button
              small
              variant="secondary"
              onClick={() => {
                setDiscount(undefined);
                setLines(lines.map(({ item, quantity }) => ({ item, quantity })));
              }}
            >
              Remove the discounts
            </Button>
          )}
        </div>
      )}

      {quote && (
        <div className="space-y-2">
          <PayButton main disabled={!ready} onClick={() => void sell(first!.payment)}>
            {busy ? 'Working…' : first!.main}
          </PayButton>
          {others.map((o) => (
            <PayButton key={o.key} disabled={!ready} onClick={() => void sell(o.payment)}>
              {o.label}
            </PayButton>
          ))}
        </div>
      )}

      {/* On a phone a link leads down here. Without the price the cart is so short that the page could not scroll to it. */}
      {lines.length > 0 && !quote && <div aria-hidden className="h-dvh md:hidden" />}

      {editing && quote && (
        <DiscountDialog
          line={lines.find((l) => l.item.variantId === editing)}
          lines={lines}
          quote={quote}
          discount={discount}
          onLine={(variantId, next) => change(variantId, { discount: next })}
          onSale={setDiscount}
          onClose={() => setEditing(undefined)}
        />
      )}
    </div>
  );
}

/** A payment whose answer never came: nothing else can be done with the cart until it is known how it went. */
function NotSure({ error, busy, onCheck }: { error: string | undefined; busy: boolean; onCheck: () => void }) {
  return (
    <div className="space-y-4">
      <h2 className="font-display text-lg">Not sure yet</h2>
      <ErrorNote>{error}</ErrorNote>
      <p className="text-sm">It is not known whether this was sold. Check before you take the money another way. Checking never charges twice.</p>
      <Button disabled={busy} onClick={onCheck}>
        {busy ? 'Checking…' : 'Check again'}
      </Button>
      <p className="text-sm text-muted">
        If this goes on, look for it in{' '}
        <Link href="/shop" className="text-brand-ink underline">
          today’s sales
        </Link>
        .
      </p>
    </div>
  );
}

function Lines({
  lines,
  quote,
  money,
  disabled,
  current,
  onChange,
  onDiscount,
}: {
  lines: Line[];
  quote: Quote | undefined;
  money: (amount: number) => string;
  disabled: boolean;
  current: boolean;
  onChange: (variantId: string, next: Partial<Line>) => void;
  onDiscount: (variantId: string) => void;
}) {
  return (
    <ul aria-label="Items" className="divide-y divide-border border-y border-border">
      {lines.map((line) => {
        const { variantId, name } = line.item;
        const priced = quote?.lines.find((l) => l.variantId === variantId);
        return (
          <li key={variantId} className="space-y-2 py-3 text-sm">
            <div className="flex justify-between gap-2">
              <span className="font-semibold break-words">{name}</span>
              <span className="whitespace-nowrap tabular-nums">{priced && money(priced.amount)}</span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-2">
                <Button variant="secondary" disabled={disabled} aria-label={`One less ${name}`} onClick={() => onChange(variantId, { quantity: line.quantity - 1 })}>
                  {line.quantity === 1 ? <Trash2 aria-hidden size={18} strokeWidth={1.75} /> : <Minus aria-hidden size={18} strokeWidth={1.75} />}
                </Button>
                <span aria-label="Quantity" className="min-w-6 text-center text-base font-semibold tabular-nums">
                  {line.quantity}
                </span>
                <Button variant="secondary" disabled={disabled} aria-label={`One more ${name}`} onClick={() => onChange(variantId, { quantity: line.quantity + 1 })}>
                  <Plus aria-hidden size={18} strokeWidth={1.75} />
                </Button>
              </span>
              <Button small variant="ghost" disabled={disabled || !current} aria-label={`Discount on ${name}`} onClick={() => onDiscount(variantId)}>
                {line.discount ? `${money(line.discount.amount)} off` : 'Discount'}
              </Button>
            </div>
            {priced?.onlyLeft != null && <p className="text-danger">{priced.onlyLeft > 0 ? `Only ${priced.onlyLeft} left` : 'Out of stock'}</p>}
          </li>
        );
      })}
    </ul>
  );
}

/** A discount on `line`, or on the whole sale when there is none. One on the sale comes off what is left after those on its lines. */
function DiscountDialog({
  line,
  lines,
  quote,
  discount,
  onLine,
  onSale,
  onClose,
}: {
  line: Line | undefined;
  lines: Line[];
  quote: Quote;
  discount: Discount | undefined;
  onLine: (variantId: string, discount: Discount | undefined) => void;
  onSale: (discount: Discount | undefined) => void;
  onClose: () => void;
}) {
  const listed = (variantId: string) => quote.lines.find((l) => l.variantId === variantId)?.listedAmount;
  const saleBase = quote.lines.reduce((sum, l) => sum + l.listedAmount, 0) - lines.reduce((sum, l) => sum + (l.discount?.amount ?? 0), 0);
  return (
    <Modal title={line ? `Discount on ${line.item.name}` : 'Discount on the whole sale'} onClose={onClose}>
      <DiscountForm
        of={line ? listed(line.item.variantId)! : saleBase}
        currency={quote.currency}
        current={line ? line.discount : discount}
        onCancel={onClose}
        onSave={(next) => {
          if (line) onLine(line.item.variantId, next);
          else onSale(next);
          onClose();
        }}
      />
    </Modal>
  );
}

const Total = ({ term, value }: { term: string; value: string }) => (
  <div className="flex justify-between gap-4 text-muted">
    <dt>{term}</dt>
    <dd>{value}</dd>
  </div>
);

function PayButton({ main = false, disabled, onClick, children }: { main?: boolean; disabled: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={`block w-full rounded-md px-4 font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-ink disabled:cursor-not-allowed disabled:opacity-50 ${
        main ? 'bg-brand py-4 text-lg text-brand-text hover:bg-brand/90' : 'min-h-11 border border-border-strong bg-surface py-2.5 text-sm hover:bg-sunken/60'
      }`}
    >
      {children}
    </button>
  );
}

/** Who is buying. Whoever has just checked in is one tap away. */
function CustomerPicker({
  location,
  customer,
  disabled,
  onChange,
}: {
  location: Location;
  customer: TillCustomer | undefined;
  disabled: boolean;
  onChange: (customer: TillCustomer | undefined) => void;
}) {
  const { orgId } = useStaff();
  const recent = useLoad<TillCustomer[]>(() => api.GET('/v1/orgs/{orgId}/till/customers', { params: { path: { orgId }, query: { locationId: location.id } } }), [
    orgId,
    location.id,
  ]);
  // People go on arriving while the till stands open.
  usePoll(!customer, recent, 20_000);
  if (customer) {
    return (
      <div className="flex items-center justify-between gap-2 rounded-md bg-sunken px-3 py-2 text-sm">
        <span className="flex min-w-0 items-center gap-2">
          <Avatar name={fullName(customer)} size="sm" />
          <span className="min-w-0">
            <span className="block font-semibold break-words">{fullName(customer)}</span>
            {customer.paymentMethods.length === 0 && <span className="block text-muted">No stored payment method</span>}
          </span>
        </span>
        <Button small variant="ghost" disabled={disabled} onClick={() => onChange(undefined)}>
          Remove
        </Button>
      </div>
    );
  }
  return (
    <div className="text-sm">
      <p className="text-muted">Walk-in. Search or scan to choose a member{recent.data?.length ? ', or tap who just checked in:' : '.'}</p>
      {!!recent.data?.length && (
        <div role="group" aria-label="Just checked in" className="mt-2 flex flex-wrap gap-2">
          {recent.data.map((c) => (
            <Button key={c.id} small variant="secondary" disabled={disabled} onClick={() => onChange(c)}>
              {fullName(c)}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}
