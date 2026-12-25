'use client';

import { Minus, Plus, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, failure, type Body, type Location, type Quote, type SaleDetail, type Till, type TillCustomer, type TillItem } from '@/lib/api';
import { methodLabel } from '@/components/billing';
import { byCode, DiscountForm, ReceiptForm, ScanBar, type Discount } from '@/components/retail';
import { LocationSelect, useDeskLocation } from '@/components/schedule';
import { formatDate, formatMoney, fullName } from '@/lib/format';
import { useDebounced, useLoad, usePoll, useRequestId } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { ActionButton, Avatar, Button, EmptyState, ErrorNote, Field, LinkButton, LoadError, Loading, Modal } from '../../ui';

type Payment = Body<'/v1/orgs/{orgId}/sales', 'post'>['payment'];
interface Line {
  item: TillItem;
  quantity: number;
  discount?: Discount;
}

export default function TillPage() {
  const { orgId } = useStaff();
  const locations = useLoad<Location[]>(() => api.GET('/v1/orgs/{orgId}/locations', { params: { path: { orgId } } }), [orgId]);
  const [location, choose] = useDeskLocation(locations.data);
  if (!locations.data) return locations.error ? <LoadError error={locations.error} onRetry={locations.reload} /> : <Loading />;
  if (!location) {
    return (
      <EmptyState title="Add a location first" action={<LinkButton href="/settings">Open settings</LinkButton>}>
        Stock is kept, and sold, at a location.
      </EmptyState>
    );
  }
  return (
    <>
      <h1 className="sr-only">Till</h1>
      {/* A cart belongs to the shelves it is sold from. */}
      <Counter
        key={location.id}
        location={location}
        chooser={(blocked) => locations.data!.length > 1 && <LocationSelect locations={locations.data!} value={location.id} disabled={blocked} onChange={choose} />}
      />
    </>
  );
}

function Counter({ location, chooser }: { location: Location; chooser: (blocked: boolean) => ReactNode }) {
  const { orgId, can } = useStaff();
  const till = useLoad<Till>(() => api.GET('/v1/orgs/{orgId}/till', { params: { path: { orgId }, query: { locationId: location.id } } }), [orgId, location.id]);
  const [lines, setLines] = useState<Line[]>([]);
  const [discount, setDiscount] = useState<Discount>();
  const [customer, setCustomer] = useState<TillCustomer>();
  const [sale, setSale] = useState<SaleDetail>();
  const [q, setQ] = useState('');
  const [category, setCategory] = useState<string>();
  const [scanProblem, setScanProblem] = useState<string>();
  /** A payment is being taken, or it is not known how one went: what it is for, and where, must not change. */
  const [locked, setLocked] = useState(false);

  function clear() {
    setLines([]);
    setDiscount(undefined);
    setCustomer(undefined);
    setSale(undefined);
    setScanProblem(undefined);
  }

  const blocked = locked || sale?.status === 'at_reader';
  function add(item: TillItem) {
    if (blocked) return;
    // Whoever comes next does not have to wait for a tap on "New sale".
    if (sale) clear();
    setScanProblem(undefined);
    setLines((now) => {
      const before = sale ? [] : now;
      return before.some((l) => l.item.variantId === item.variantId)
        ? before.map((l) => (l.item.variantId === item.variantId ? { ...l, quantity: l.quantity + 1 } : l))
        : [...before, { item, quantity: 1 }];
    });
  }

  const items = till.data?.items ?? [];
  async function scanned(code: string) {
    const item = byCode(items, code);
    if (item) return add(item);
    setScanProblem(undefined);
    try {
      const result = await api.POST('/v1/orgs/{orgId}/till/customers/identify', { params: { path: { orgId } }, body: { code } });
      if (!result.data) return setScanProblem(`No product has the code ${code.slice(0, 30)}. As a member’s code: ${failure(result)}`);
      if (sale) clear();
      setCustomer(result.data);
    } catch {
      setScanProblem('Could not reach the server. Check your connection and scan again.');
    }
  }

  const search = q.trim().toLowerCase();
  const shown = items.filter((i) => (search ? `${i.name} ${i.sku ?? ''} ${i.barcode ?? ''}`.toLowerCase().includes(search) : !category || i.category?.id === category));
  const best = (till.data?.bestSellers ?? []).flatMap((id) => items.find((i) => i.variantId === id) ?? []);
  const categories = [...new Map(items.flatMap((i) => (i.category ? [[i.category.id, i.category.name] as const] : [])))].sort((a, b) => a[1].localeCompare(b[1]));
  const count = lines.reduce((sum, l) => sum + l.quantity, 0);

  if (!till.data) return till.error ? <LoadError error={till.error} onRetry={till.reload} /> : <Loading />;
  if (items.length === 0) {
    return (
      <EmptyState title="Nothing to sell yet" action={can('retail.manage') && <LinkButton href="/shop/products">Add products</LinkButton>}>
        Products appear here once they have been added to the shop.
      </EmptyState>
    );
  }

  return (
    <div className="grid items-start gap-4 md:grid-cols-[minmax(0,1fr)_19rem] lg:grid-cols-[minmax(0,1fr)_23rem]">
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-start">
          <form
            onSubmit={(event) => {
              event.preventDefault();
              // A scanner types into the box when that has the focus.
              const item = byCode(items, q) ?? (shown.length === 1 ? shown[0] : undefined);
              if (!item) return;
              add(item);
              setQ('');
            }}
          >
            <Field label="Find a product or a member" type="search" value={q} maxLength={100} autoComplete="off" onChange={(event) => setQ(event.target.value)} />
          </form>
          {chooser(blocked)}
        </div>
        <ScanBar active={!blocked} onCode={(code) => void scanned(code)}>
          A connected scanner works at any time: products, and members’ check-in codes.
        </ScanBar>
        <ErrorNote>{scanProblem}</ErrorNote>
        <LoadError error={till.error} onRetry={till.reload} />
        {search.length >= 2 && (
          <Customers
            q={search}
            location={location}
            onPick={(c) => {
              if (blocked) return;
              if (sale) clear();
              setCustomer(c);
              setQ('');
            }}
          />
        )}
        {!search && best.length > 0 && <Items title="Best sellers" items={best} blocked={blocked} onAdd={add} />}
        {!search && categories.length > 1 && (
          <div role="group" aria-label="Categories" className="flex flex-wrap gap-2">
            {[[undefined, 'All'] as const, ...categories].map(([id, name]) => (
              <Button key={name} small variant={id === category ? 'primary' : 'secondary'} aria-pressed={id === category} onClick={() => setCategory(id)}>
                {name}
              </Button>
            ))}
          </div>
        )}
        {shown.length > 0 && <Items title={search ? 'Products found' : 'Products'} items={shown} blocked={blocked} onAdd={add} />}
        {search && shown.length === 0 && <p className="text-sm text-muted">No product matches “{q.trim()}”.</p>}
      </div>

      <section id="cart" aria-label="Cart" className="scroll-mt-16 rounded-xl border border-border bg-surface p-4 md:sticky md:top-20 md:max-h-[calc(100vh-6rem)] md:overflow-y-auto">
        {sale ? (
          <Outcome
            sale={sale}
            customer={customer}
            onChange={(now) => {
              setSale(now);
              if (now.status !== 'at_reader') till.reload();
            }}
            onNew={clear}
            onBack={() => setSale(undefined)}
          />
        ) : (
          <Cart
            location={location}
            readers={till.data.readers}
            lines={lines}
            setLines={setLines}
            discount={discount}
            setDiscount={setDiscount}
            customer={customer}
            setCustomer={setCustomer}
            setLocked={setLocked}
            onClear={clear}
            onSold={(sold) => {
              setSale(sold);
              till.reload();
            }}
            onRefused={till.reload}
          />
        )}
      </section>

      {/* On a phone the cart is below the products. */}
      {count > 0 && !sale && (
        <a href="#cart" className="sticky bottom-3 z-20 rounded-md bg-brand px-4 py-3 text-center font-semibold text-brand-text shadow-lg md:hidden">
          Go to the cart ({count})
        </a>
      )}
    </div>
  );
}

function Items({ title, items, blocked, onAdd }: { title: string; items: TillItem[]; blocked: boolean; onAdd: (item: TillItem) => void }) {
  return (
    <section aria-label={title}>
      <h2 className="mb-2 text-sm font-semibold text-muted">{title}</h2>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
        {items.map((item) => {
          const gone = item.onHand !== null && item.onHand <= 0 && !item.allowOversell;
          return (
            <button
              key={item.variantId}
              type="button"
              disabled={blocked || gone}
              onClick={() => onAdd(item)}
              className="flex min-h-24 flex-col justify-between rounded-md border border-border bg-surface p-3 text-left transition-colors hover:border-brand-ink focus-visible:outline-2 focus-visible:outline-brand-ink active:bg-brand-soft disabled:cursor-not-allowed disabled:opacity-50"
            >
              <span>
                <span className="block text-sm font-semibold break-words">{item.productName}</span>
                {item.variantName && <span className="block text-sm text-muted">{item.variantName}</span>}
              </span>
              <span className="mt-1 flex flex-wrap items-baseline justify-between gap-x-2">
                <span className="font-display tabular-nums text-base">{formatMoney(item.totalAmount, item.currency)}</span>
                {item.onHand !== null && <span className="text-xs text-muted">{gone ? 'Out of stock' : `${item.onHand} left`}</span>}
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}

function Customers({ q, location, onPick }: { q: string; location: Location; onPick: (customer: TillCustomer) => void }) {
  const { orgId } = useStaff();
  const search = useDebounced(q);
  const found = useLoad<TillCustomer[]>(
    () => api.GET('/v1/orgs/{orgId}/till/customers', { params: { path: { orgId }, query: { locationId: location.id, q: search } } }),
    [orgId, location.id, search],
  );
  if (found.error) return <ErrorNote>{found.error}</ErrorNote>;
  if (!found.data?.length) return null;
  return (
    <section aria-labelledby="till-members">
      {/* People are not products: they stand apart, each with a face, so that a tap on one is never mistaken for a sale. */}
      <h2 id="till-members" className="mb-2 text-sm font-semibold text-muted">
        Members
      </h2>
      <ul aria-label="People found" className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-surface">
        {found.data.map((c) => (
          <li key={c.id}>
            <button type="button" onClick={() => onPick(c)} className="flex min-h-12 w-full items-center gap-3 px-3 py-2 text-left text-sm transition-colors hover:bg-sunken/60 focus-visible:-outline-offset-2">
              <Avatar name={fullName(c)} size="sm" />
              <span className="min-w-0 flex-1">
                <span className="block font-semibold break-words">{fullName(c)}</span>
                <span className="block truncate text-muted">{c.email ?? 'No email'}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Cart({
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
  const key = JSON.stringify([cart.lines, cart.discount]);
  const quoted = useLoad<{ key: string; quote: Quote }>(
    lines.length
      ? async () => {
          const { data, ...rest } = await api.POST('/v1/orgs/{orgId}/till/quote', { params: { path: { orgId } }, body: cart });
          return { ...rest, data: data && { key, quote: data } };
        }
      : null,
    [orgId, key],
  );
  const quote = lines.length ? quoted.data?.quote : undefined;
  const current = quoted.data?.key === key && !quoted.loading && !quoted.error;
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
      request.settle(result);
      sure = result.response.status < 500;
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

  if (unsure) {
    return (
      <div className="space-y-4">
        <h2 className="font-display text-lg">Not sure yet</h2>
        <ErrorNote>{error}</ErrorNote>
        <p className="text-sm">It is not known whether this was sold. Check before you take the money another way. Checking never charges twice.</p>
        <Button disabled={busy} onClick={() => void sell(unsure)}>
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

  const money = (amount: number) => formatMoney(amount, quote?.currency ?? lines[0]!.item.currency);
  const total = quote ? money(quote.amount) : '';
  const stored = customer?.paymentMethods ?? [];
  const charging = (m: TillCustomer['paymentMethods'][number]) => {
    const name = m.owner ? `${methodLabel(m)}, of ${m.owner}` : methodLabel(m);
    return { key: m.id, main: `Charge ${total} to ${name}`, label: `Charge ${name}`, payment: { type: 'method' as const, paymentMethodId: m.id } };
  };
  const options: Array<{ key: string; main: string; label: string; payment: Payment }> =
    quote?.amount === 0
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
  const [first, ...others] = options;
  const ready = current && enough && !busy;
  const edited = lines.find((l) => l.item.variantId === editing);
  const listed = (variantId: string) => quote?.lines.find((l) => l.variantId === variantId)?.listedAmount;
  const saleBase = quote ? quote.lines.reduce((sum, l) => sum + l.listedAmount, 0) - lines.reduce((sum, l) => sum + (l.discount?.amount ?? 0), 0) : 0;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-display text-lg">Cart</h2>
        {(lines.length > 0 || customer) && (
          <Button small variant="ghost" disabled={busy} onClick={onClear}>
            Clear
          </Button>
        )}
      </div>

      <CustomerPicker location={location} customer={customer} disabled={busy} onChange={setCustomer} />

      {lines.length === 0 ? (
        <p className="text-sm text-muted">Tap a product to add it.</p>
      ) : (
        <ul aria-label="Items" className="divide-y divide-border border-y border-border">
          {lines.map((line) => {
            const { variantId, name } = line.item;
            const priced = quote?.lines.find((l) => l.variantId === variantId);
            return (
              <li key={variantId} className="space-y-2 py-3 text-sm">
                <div className="flex justify-between gap-2">
                  <span className="font-semibold break-words">{name}</span>
                  <span className="tabular-nums whitespace-nowrap">{priced && money(priced.amount)}</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-2">
                    <Button variant="secondary" disabled={busy} aria-label={`One less ${name}`} onClick={() => change(variantId, { quantity: line.quantity - 1 })}>
                      {line.quantity === 1 ? <Trash2 aria-hidden size={18} strokeWidth={1.75} /> : <Minus aria-hidden size={18} strokeWidth={1.75} />}
                    </Button>
                    <span aria-label="Quantity" className="tabular-nums min-w-6 text-center text-base font-semibold">
                      {line.quantity}
                    </span>
                    <Button variant="secondary" disabled={busy} aria-label={`One more ${name}`} onClick={() => change(variantId, { quantity: line.quantity + 1 })}>
                      <Plus aria-hidden size={18} strokeWidth={1.75} />
                    </Button>
                  </span>
                  <Button small variant="ghost" disabled={busy || !current} aria-label={`Discount on ${name}`} onClick={() => setEditing(variantId)}>
                    {line.discount ? `${money(line.discount.amount)} off` : 'Discount'}
                  </Button>
                </div>
                {priced?.onlyLeft != null && <p className="text-danger">{priced.onlyLeft > 0 ? `Only ${priced.onlyLeft} left` : 'Out of stock'}</p>}
              </li>
            );
          })}
        </ul>
      )}

      {quote && (
        <>
          <dl aria-label="Totals" className="space-y-1 text-sm">
            {quote.discountAmount > 0 && <Total term="Discounts" value={`−${money(quote.discountAmount)}`} />}
            {quote.taxAmount > 0 && <Total term="Tax" value={money(quote.taxAmount)} />}
            <div className="font-display tabular-nums flex justify-between gap-4 text-2xl">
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

      {editing && quote && (
        <Modal title={edited ? `Discount on ${edited.item.name}` : 'Discount on the whole sale'} onClose={() => setEditing(undefined)}>
          <DiscountForm
            of={edited ? listed(edited.item.variantId)! : saleBase}
            currency={quote.currency}
            current={edited ? edited.discount : discount}
            onCancel={() => setEditing(undefined)}
            onSave={(next) => {
              if (edited) change(edited.item.variantId, { discount: next });
              else setDiscount(next);
              setEditing(undefined);
            }}
          />
        </Modal>
      )}
    </div>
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

const LOOK_EVERY_MS = 2000;

/** What became of the sale: it waits for the card, went through, or did not. */
function Outcome({
  sale,
  customer,
  onChange,
  onNew,
  onBack,
}: {
  sale: SaleDetail;
  customer: TillCustomer | undefined;
  onChange: (sale: SaleDetail) => void;
  onNew: () => void;
  onBack: () => void;
}) {
  const { orgId, timezone } = useStaff();
  const path = { orgId, saleId: sale.id };
  const waiting = sale.status === 'at_reader';
  const [looks, setLooks] = useState(0);
  const [problem, setProblem] = useState<string>();
  const latest = useRef(onChange);
  latest.current = onChange;
  const id = sale.id;

  useEffect(() => {
    if (!waiting) return;
    let stopped = false;
    const timer = setTimeout(async () => {
      const result = await api.POST('/v1/orgs/{orgId}/sales/{saleId}/refresh', { params: { path: { orgId, saleId: id } } }).catch(() => undefined);
      if (stopped) return;
      setProblem(!result ? 'Could not reach the server. Still trying…' : failure(result, 'Could not ask how the payment is going'));
      if (result?.data && result.data.status !== 'at_reader') latest.current(result.data);
      else setLooks((n) => n + 1);
    }, LOOK_EVERY_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [waiting, looks, orgId, id]);

  const amount = formatMoney(sale.amount, sale.currency);
  if (waiting) {
    return (
      <div className="space-y-4">
        <h2 className="font-display text-lg">{amount} at the card reader</h2>
        <p role="status" className="text-sm">
          Waiting for the card…
        </p>
        <ErrorNote>{problem}</ErrorNote>
        <ActionButton
          small={false}
          busy="Canceling…"
          onAction={async () => {
            const result = await api.POST('/v1/orgs/{orgId}/sales/{saleId}/cancel-payment', { params: { path } });
            const message = failure(result, 'Could not cancel the payment');
            if (message) return message;
            onChange(result.data!);
          }}
        >
          Cancel the payment
        </ActionButton>
      </div>
    );
  }
  if (sale.status === 'void') {
    return (
      <div className="space-y-4">
        <h2 className="font-display text-lg">Not sold</h2>
        <ErrorNote>{sale.problem ?? 'The payment did not go through'}</ErrorNote>
        <div className="flex flex-wrap gap-2">
          <Button onClick={onBack}>Pay another way</Button>
          <Button variant="secondary" onClick={onNew}>
            New sale
          </Button>
        </div>
      </div>
    );
  }
  return (
    <div className="space-y-4">
      <div role="status">
        <h2 className="font-display text-lg">Sold for {amount}</h2>
        <p className="mt-1 text-sm">
          {sale.status === 'on_account'
            ? `It is on ${customer?.firstName ?? 'the member'}’s account${customer?.nextRenewal ? ` and will be charged${customer.renewalPaidBy ? ` to ${customer.renewalPaidBy}` : ''} on ${formatDate(customer.nextRenewal, timezone)}` : ''}.`
            : sale.status === 'settling'
              ? 'The payment is on its way. It can still fail; the sale then shows as unpaid.'
              : sale.status === 'paid'
                ? 'Paid.'
                : 'It has not been paid.'}
        </p>
      </div>
      <Button onClick={onNew}>New sale</Button>
      {sale.status === 'paid' && sale.amount > 0 && <ReceiptForm saleId={sale.id} email={customer?.email} />}
      <p className="text-sm">
        <Link href={`/shop/sales/${sale.id}`} className="text-brand-ink underline">
          Open the sale
        </Link>
      </p>
    </div>
  );
}
