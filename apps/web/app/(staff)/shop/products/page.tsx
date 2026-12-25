'use client';

import { useRef, useState } from 'react';
import { api, failure, type Location, type Product, type ProductCategory, type ProductVariant, type TaxRate } from '@/lib/api';
import { useCommerce } from '@/components/commerce';
import { variantLabel, variantName } from '@/components/retail';
import { formatMoney, minorToInput, moneyHint, parseMoney, taxLabel, text, wholeNumber } from '@/lib/format';
import { useLoad, useRequestId } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { ActionButton, Badge, Button, Card, Checkbox, EmptyState, ErrorNote, Field, Form, LinkButton, Loading, Modal, Notice, PageHeader, Select, Table, Td, Textarea, Th } from '../../../ui';

const NONE = 'none';
/** At any location that has ever had some; what never came in anywhere is low too. */
const isLow = (v: ProductVariant) => v.lowStockThreshold !== null && v.active && (!v.stock.length || v.stock.some((s) => s.onHand <= v.lowStockThreshold!));

export default function ProductsPage() {
  const { orgId } = useStaff();
  const { nameOf } = useCommerce();
  const path = { orgId };
  const products = useLoad<Product[]>(() => api.GET('/v1/orgs/{orgId}/products', { params: { path } }), [orgId]);
  const categories = useLoad<ProductCategory[]>(() => api.GET('/v1/orgs/{orgId}/product-categories', { params: { path } }), [orgId]);
  const locations = useLoad<Location[]>(() => api.GET('/v1/orgs/{orgId}/locations', { params: { path } }), [orgId]);
  const taxRates = useLoad<TaxRate[]>(() => api.GET('/v1/orgs/{orgId}/tax-rates', { params: { path } }), [orgId]);
  const [q, setQ] = useState('');
  const [category, setCategory] = useState('');
  const [show, setShow] = useState<'sold' | 'low' | 'gone'>('sold');
  const [editing, setEditing] = useState<Product | 'new'>();
  const [stocking, setStocking] = useState<Product>();
  const [sorting, setSorting] = useState(false);

  const search = q.trim().toLowerCase();
  const rows = (products.data ?? []).filter(
    (p) =>
      (show === 'gone' ? !p.active : p.active) &&
      (show !== 'low' || p.variants.some(isLow)) &&
      (!category || (category === NONE ? !p.category : p.category?.id === category)) &&
      (!search || [p.name, ...p.variants.flatMap((v) => [variantName(v), v.sku, v.barcode])].some((words) => words?.toLowerCase().includes(search))),
  );
  const places = locations.data ?? [];
  const close = () => {
    setEditing(undefined);
    setStocking(undefined);
    products.reload();
  };

  return (
    <>
      <PageHeader
        title="Products"
        actions={
          <>
            <Button variant="secondary" onClick={() => setSorting(true)}>
              Categories
            </Button>
            <Button onClick={() => setEditing('new')}>Add product</Button>
          </>
        }
      />
      <Card>
        <div className="mb-4 grid gap-4 sm:grid-cols-3">
          <Field label="Search" type="search" value={q} maxLength={100} placeholder="Name, SKU or barcode" onChange={(event) => setQ(event.target.value)} />
          <Select label="Category" value={category} onChange={(event) => setCategory(event.target.value)}>
            <option value="">All</option>
            {(categories.data ?? []).map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
            <option value={NONE}>Without a category</option>
          </Select>
          <Select label="Show" value={show} onChange={(event) => setShow(event.target.value as typeof show)}>
            <option value="sold">On sale</option>
            <option value="low">Low on stock</option>
            <option value="gone">No longer sold</option>
          </Select>
        </div>
        <ErrorNote>{products.error}</ErrorNote>
        {!products.data && !products.error && <Loading />}
        {products.data?.length === 0 && (
          <EmptyState title="No products yet" action={<Button onClick={() => setEditing('new')}>Add product</Button>}>
            Add what you sell over the counter: drinks, clothing, gear.
          </EmptyState>
        )}
        {!!products.data?.length && rows.length === 0 && <p className="text-sm text-muted">{show === 'low' ? 'Nothing is low on stock.' : 'No product matches.'}</p>}
        {rows.length > 0 && (
          <Table
            caption="Products"
            head={
              <>
                <Th>Product</Th>
                <Th>Price</Th>
                <Th>In stock</Th>
                <Th>Actions</Th>
              </>
            }
          >
            {rows.map((p) => (
              <tr key={p.id}>
                <Td>
                  <span className="font-medium">{p.name}</span>
                  {p.category && <span className="block text-xs text-muted">{p.category.name}</span>}
                  {p.keptIn && <span className="block text-xs text-muted">Kept in {nameOf(p.keptIn)}</span>}
                </Td>
                <Td className="whitespace-nowrap">
                  {[...new Set(p.variants.filter((v) => v.active).map((v) => formatMoney(v.priceAmount, p.currency)))].join(', ') || '—'}
                </Td>
                <Td>{p.trackStock ? <Stock product={p} places={places} /> : <span className="text-muted">Not counted</span>}</Td>
                <Td>
                  <span className="flex flex-wrap gap-2">
                    {p.trackStock && p.active && (
                      <Button small variant="secondary" onClick={() => setStocking(p)}>
                        Change stock
                      </Button>
                    )}
                    <Button small variant="secondary" onClick={() => setEditing(p)}>
                      Edit
                    </Button>
                    {p.trackStock && (
                      <LinkButton small href={`/shop/stock?productId=${p.id}`}>
                        History
                      </LinkButton>
                    )}
                  </span>
                </Td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      {editing && (
        <Modal wide title={editing === 'new' ? 'Add product' : `Edit ${editing.name}`} onClose={() => setEditing(undefined)}>
          <ProductForm
            product={editing === 'new' ? undefined : editing}
            categories={categories.data ?? []}
            taxRates={taxRates.data ?? []}
            onCancel={() => setEditing(undefined)}
            onDone={close}
          />
        </Modal>
      )}
      {stocking && (
        <Modal title={`Stock of ${stocking.name}`} onClose={() => setStocking(undefined)}>
          <StockForm product={stocking} places={places} onCancel={() => setStocking(undefined)} onDone={close} />
        </Modal>
      )}
      {sorting && (
        <Modal
          title="Categories"
          onClose={() => {
            setSorting(false);
            products.reload();
          }}
        >
          <Categories categories={categories.data ?? []} onChanged={categories.reload} />
        </Modal>
      )}
    </>
  );
}

function Stock({ product, places }: { product: Product; places: Location[] }) {
  return (
    <ul className="space-y-0.5">
      {product.variants
        .filter((v) => v.active)
        .map((v) => (
          <li key={v.id}>
            {variantName(v) && `${variantName(v)}: `}
            {v.stock.length === 0
              ? 0
              : v.stock.map((s) => (places.length > 1 ? `${s.onHand} at ${places.find((l) => l.id === s.locationId)?.name ?? 'another location'}` : s.onHand)).join(', ')}{' '}
            {isLow(v) && <Badge tone="warn">Low</Badge>}
          </li>
        ))}
    </ul>
  );
}

function ProductForm({
  product,
  categories,
  taxRates,
  onCancel,
  onDone,
}: {
  product?: Product;
  categories: ProductCategory[];
  taxRates: TaxRate[];
  onCancel: () => void;
  onDone: () => void;
}) {
  const { org, orgId } = useStaff();
  const { nameOf } = useCommerce();
  // Decided there: a change made here would be gone with the next comparison.
  const kept = !!product?.keptIn;
  const currency = product?.currency ?? org.defaultCurrency;
  const next = useRef(0);
  const [rows, setRows] = useState<Array<{ key: string; variant?: ProductVariant }>>(() => {
    const sold = (product?.variants ?? []).filter((v) => v.active || !product!.active).map((variant) => ({ key: variant.id, variant }));
    return sold.length ? sold : [{ key: 'new' }];
  });
  const [tracked, setTracked] = useState(product?.trackStock ?? true);

  return (
    <Form
      submit={product ? 'Save changes' : 'Add product'}
      onCancel={onCancel}
      onSubmit={async (form) => {
        const variants = [];
        for (const { key, variant } of rows) {
          const priceAmount = parseMoney(text(form, `price-${key}`) ?? '', currency);
          if (priceAmount === null) return `Enter a price for every variant. ${moneyHint(currency)}.`;
          const cost = text(form, `cost-${key}`);
          const costAmount = cost ? parseMoney(cost, currency) : null;
          if (cost && costAmount === null) return `Enter a cost, or leave it empty. ${moneyHint(currency)}.`;
          const lowStockThreshold = tracked ? wholeNumber(form, `low-${key}`) : (variant?.lowStockThreshold ?? null);
          if (Number.isNaN(lowStockThreshold)) return 'Enter a whole number to warn at, or leave it empty.';
          variants.push({
            ...(variant ? { id: variant.id } : {}),
            size: text(form, `size-${key}`) ?? null,
            color: text(form, `color-${key}`) ?? null,
            sku: text(form, `sku-${key}`) ?? null,
            barcode: text(form, `barcode-${key}`) ?? null,
            priceAmount,
            costAmount,
            taxRateId: text(form, `tax-${key}`) ?? null,
            lowStockThreshold,
          });
        }
        const body = {
          name: text(form, 'name') ?? '',
          description: text(form, 'description') ?? null,
          categoryId: text(form, 'categoryId') ?? null,
          trackStock: tracked,
          allowOversell: tracked && form.get('allowOversell') === 'on',
          variants,
        };
        const result = product
          ? await api.PUT('/v1/orgs/{orgId}/products/{productId}', { params: { path: { orgId, productId: product.id } }, body: { ...body, active: kept ? product.active : form.get('active') === 'on' } })
          : await api.POST('/v1/orgs/{orgId}/products', { params: { path: { orgId } }, body });
        const message = failure(result, 'Could not save the product');
        if (message) return message;
        onDone();
      }}
    >
      {kept && (
        <Notice>
          This product is kept in {nameOf(product.keptIn!)}. Change its name, description, variants, prices and codes there, and they change here too. Its category, taxes and warnings are set
          here.
        </Notice>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Name" name="name" readOnly={kept} required maxLength={120} defaultValue={product?.name} placeholder="e.g. T-shirt" />
        <Select label="Category" name="categoryId" defaultValue={product?.category?.id ?? ''}>
          <option value="">None</option>
          {categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
      </div>
      <Textarea label="Description (optional)" name="description" readOnly={kept} rows={2} maxLength={2000} defaultValue={product?.description ?? ''} />
      {rows.map(({ key, variant }, index) => (
        <fieldset key={key} className="space-y-3 rounded-control border border-border p-3">
          <legend className="px-1 text-sm font-semibold">{rows.length > 1 ? `Variant ${index + 1}` : 'Price and codes'}</legend>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label={`Price (${currency})`} name={`price-${key}`} readOnly={kept} required inputMode="decimal" defaultValue={variant && minorToInput(variant.priceAmount, currency)} />
            <Field label="Size" name={`size-${key}`} readOnly={kept} maxLength={40} defaultValue={variant?.size ?? ''} />
            <Field label="Color" name={`color-${key}`} readOnly={kept} maxLength={40} defaultValue={variant?.color ?? ''} />
            <Field label="Barcode" name={`barcode-${key}`} readOnly={kept} maxLength={60} autoComplete="off" defaultValue={variant?.barcode ?? ''} />
            <Field label="SKU" name={`sku-${key}`} readOnly={kept} maxLength={60} autoComplete="off" defaultValue={variant?.sku ?? ''} />
            <Select label="Tax" name={`tax-${key}`} defaultValue={variant?.taxRateId ?? ''}>
              <option value="">None</option>
              {taxRates
                .filter((t) => t.active || t.id === variant?.taxRateId)
                .map((t) => (
                  <option key={t.id} value={t.id}>
                    {taxLabel(t)}
                  </option>
                ))}
            </Select>
            <Field
              label={`Cost (${currency})`}
              name={`cost-${key}`}
              inputMode="decimal"
              defaultValue={typeof variant?.costAmount === 'number' ? minorToInput(variant.costAmount, currency) : ''}
              hint="What one costs you, without sales tax. For the margin in reports"
            />
            {tracked && <Field label="Low at" name={`low-${key}`} inputMode="numeric" defaultValue={variant?.lowStockThreshold ?? ''} hint="Marked low when this many or fewer are left" />}
          </div>
          {!kept && rows.length > 1 && (
            <Button small variant="danger" onClick={() => setRows(rows.filter((r) => r.key !== key))}>
              {variant ? 'Stop selling this variant' : 'Remove'}
            </Button>
          )}
        </fieldset>
      ))}
      {!kept && (
        <Button small variant="secondary" onClick={() => setRows([...rows, { key: `new-${++next.current}` }])}>
          Add a variant
        </Button>
      )}
      <Checkbox label="Count the stock" disabled={kept} checked={tracked} onChange={(event) => setTracked(event.target.checked)} hint="Clear this for what never runs out, such as a coffee" />
      {tracked && <Checkbox label="Sell it even when none are left" name="allowOversell" defaultChecked={product?.allowOversell} hint="The stock then goes below zero" />}
      {product && <Checkbox label="On sale" name="active" disabled={kept} defaultChecked={product.active} hint="Clear this to take it off the till. What was sold stays in the books" />}
    </Form>
  );
}

function StockForm({ product, places: all, onCancel, onDone }: { product: Product; places: Location[]; onCancel: () => void; onDone: () => void }) {
  const { orgId } = useStaff();
  const { countedElsewhere, nameOf } = useCommerce();
  const places = all.filter((l) => !countedElsewhere(product, l.id));
  const request = useRequestId();
  const [kind, setKind] = useState<'receive' | 'transfer' | 'adjust'>('receive');
  const [from, setFrom] = useState(places[0]?.id ?? '');
  const variants = product.variants.filter((v) => v.active);
  const onHand = (v: ProductVariant) => v.stock.find((s) => s.locationId === from)?.onHand ?? 0;
  const options = (list: Location[]) =>
    list.map((l) => (
      <option key={l.id} value={l.id}>
        {l.name}
      </option>
    ));
  const there = places.length < all.length && (
    <Notice>
      The stock of {product.name} is kept in {nameOf(product.keptIn!)}
      {places.length > 0 && ` at ${all.filter((l) => !places.includes(l)).map((l) => l.name).join(', ')}`}. Receive, count and correct it there, and it changes here too.
    </Notice>
  );
  if (there && !places.length) return there;
  if (!places.length) return <p className="text-sm">Stock is kept at a location. Add one in Settings first.</p>;
  return (
    <Form
      submit={kind === 'receive' ? 'Add to stock' : kind === 'transfer' ? 'Move' : 'Correct'}
      onCancel={onCancel}
      onSubmit={async (form) => {
        const reason = text(form, 'reason');
        const common = { requestId: request.idFor(), locationId: from };
        let body;
        if (kind === 'adjust') {
          const typed = text(form, 'change') ?? '';
          if (!/^[+\-−]?\d{1,4}$/.test(typed) || Number(typed.replace('−', '-')) === 0) return 'Enter how many to add, or to take away with a minus in front, such as -2.';
          if (!reason) return 'Give a reason. It stays in the stock history.';
          body = { ...common, kind, variantId: text(form, 'variantId') ?? '', quantity: Number(typed.replace('−', '-')), reason };
        } else {
          const lines = variants.map((v) => ({ variantId: v.id, quantity: wholeNumber(form, `quantity-${v.id}`) ?? 0 }));
          if (lines.some((l) => Number.isNaN(l.quantity) || l.quantity > 9999)) return 'Enter whole numbers up to 9999.';
          const some = lines.filter((l) => l.quantity > 0);
          if (!some.length) return 'Enter how many of something.';
          const rest = { ...common, lines: some, ...(reason ? { reason } : {}) };
          body = kind === 'receive' ? { ...rest, kind } : { ...rest, kind, toLocationId: text(form, 'toLocationId') ?? '' };
        }
        const result = await api.POST('/v1/orgs/{orgId}/stock-changes', { params: { path: { orgId } }, body });
        request.settle(result);
        const message = failure(result, 'Could not change the stock');
        if (message) return message;
        onDone();
      }}
    >
      {there}
      <Select label="What happened" value={kind} onChange={(event) => setKind(event.target.value as typeof kind)}>
        <option value="receive">New stock came in</option>
        {places.length > 1 && <option value="transfer">Some moved to another location</option>}
        <option value="adjust">The number is wrong</option>
      </Select>
      {places.length > 1 && (
        <Select label={kind === 'transfer' ? 'From' : 'Location'} value={from} onChange={(event) => setFrom(event.target.value)}>
          {options(places)}
        </Select>
      )}
      {kind === 'transfer' && (
        <Select label="To" name="toLocationId" key={from}>
          {options(places.filter((l) => l.id !== from))}
        </Select>
      )}
      {kind === 'adjust' ? (
        <>
          <Select label="Which" name="variantId">
            {variants.map((v) => (
              <option key={v.id} value={v.id}>
                {variantLabel(product, v)}: {onHand(v)} now
              </option>
            ))}
          </Select>
          <Field label="Change" name="change" required autoComplete="off" placeholder="-2" hint="How many to add, or to take away with a minus in front" />
        </>
      ) : (
        variants.map((v) => (
          <Field
            key={v.id}
            label={variantName(v) || 'How many'}
            name={`quantity-${v.id}`}
            type="number"
            min={0}
            max={9999}
            hint={`${onHand(v)} there now`}
          />
        ))
      )}
      <Field label={kind === 'adjust' ? 'Reason' : 'Note (optional)'} name="reason" maxLength={200} placeholder={kind === 'adjust' ? 'e.g. damaged' : 'e.g. delivery 1042'} />
    </Form>
  );
}

function Categories({ categories, onChanged }: { categories: ProductCategory[]; onChanged: () => void }) {
  const { orgId } = useStaff();
  return (
    <div className="space-y-6">
      {categories.length === 0 && <p className="text-sm text-muted">Categories group the products at the till.</p>}
      <ul aria-label="Product categories" className="space-y-4">
        {categories.map((c) => (
          <li key={c.id} className="flex flex-wrap items-end gap-2">
            <Form
              submit="Rename"
              variant="secondary"
              inline
              className="grid flex-1 grid-cols-[1fr_auto] items-end gap-2"
              onSubmit={async (form) => {
                const result = await api.PATCH('/v1/orgs/{orgId}/product-categories/{categoryId}', {
                  params: { path: { orgId, categoryId: c.id } },
                  body: { name: text(form, 'name') ?? '' },
                });
                const message = failure(result, 'Could not rename the category');
                if (message) return message;
                onChanged();
              }}
            >
              <Field label={`Name of ${c.name}`} name="name" required maxLength={120} defaultValue={c.name} />
            </Form>
            <ActionButton
              variant="danger"
              small={false}
              onAction={async () => {
                const result = await api.DELETE('/v1/orgs/{orgId}/product-categories/{categoryId}', { params: { path: { orgId, categoryId: c.id } } });
                const message = failure(result, 'Could not remove the category');
                if (message) return message;
                onChanged();
              }}
            >
              Remove
            </ActionButton>
          </li>
        ))}
      </ul>
      <Form
        submit="Add"
        inline
        resetOnSuccess
        className="grid grid-cols-[1fr_auto] items-end gap-2"
        onSubmit={async (form) => {
          const result = await api.POST('/v1/orgs/{orgId}/product-categories', { params: { path: { orgId } }, body: { name: text(form, 'name') ?? '' } });
          const message = failure(result, 'Could not add the category');
          if (message) return message;
          onChanged();
        }}
      >
        <Field label="New category" name="name" required maxLength={120} placeholder="e.g. Drinks" />
      </Form>
    </div>
  );
}
