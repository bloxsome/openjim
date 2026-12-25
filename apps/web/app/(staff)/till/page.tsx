'use client';

import { useState, type ReactNode } from 'react';
import { api, failure, type Location, type SaleDetail, type Till, type TillCustomer, type TillItem } from '@/lib/api';
import { byCode, ScanBar, type Discount } from '@/components/retail';
import { LocationSelect, useDeskLocation } from '@/components/schedule';
import { formatMoney, fullName } from '@/lib/format';
import { useDebounced, useLoad } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { Avatar, Button, EmptyState, ErrorNote, Field, LinkButton, LoadError, Loading } from '../../ui';
import { Cart, type Line } from './cart';
import { Outcome } from './outcome';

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

      <section id="cart" aria-label="Cart" className="scroll-mt-16 rounded-xl border border-border bg-surface p-4 md:sticky md:top-20 md:max-h-[calc(100vh-6rem)] md:overflow-y-auto xl:top-4 xl:max-h-[calc(100vh-2rem)]">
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
