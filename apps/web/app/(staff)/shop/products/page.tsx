'use client';

import { useState } from 'react';
import { api, failure, type Location, type Product, type ProductCategory, type ProductVariant, type TaxRate } from '@/lib/api';
import { useCommerce } from '@/components/commerce';
import { variantName } from '@/components/retail';
import { formatMoney, text } from '@/lib/format';
import { useLoad } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { ActionButton, Badge, Button, Card, EmptyState, ErrorNote, Field, Form, LinkButton, Loading, Modal, PageHeader, Select, Table, Td, Th } from '../../../ui';
import { oneOf } from '../../choice';
import { ProductForm } from './product-form';
import { StockForm } from './stock-form';

const NONE = 'none';
const SHOWS = ['sold', 'low', 'gone'] as const;
/** At any location that has ever had some; what never came in anywhere is low too. */
const isLow = (v: ProductVariant) => v.lowStockThreshold !== null && v.active && (!v.stock.length || v.stock.some((s) => s.onHand <= v.lowStockThreshold!));

export default function ProductsPage() {
  const { orgId } = useStaff();
  const path = { orgId };
  const products = useLoad<Product[]>(() => api.GET('/v1/orgs/{orgId}/products', { params: { path } }), [orgId]);
  const categories = useLoad<ProductCategory[]>(() => api.GET('/v1/orgs/{orgId}/product-categories', { params: { path } }), [orgId]);
  const locations = useLoad<Location[]>(() => api.GET('/v1/orgs/{orgId}/locations', { params: { path } }), [orgId]);
  const taxRates = useLoad<TaxRate[]>(() => api.GET('/v1/orgs/{orgId}/tax-rates', { params: { path } }), [orgId]);
  const [q, setQ] = useState('');
  const [category, setCategory] = useState('');
  const [show, setShow] = useState<(typeof SHOWS)[number]>('sold');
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
          <Select label="Show" value={show} onChange={(event) => setShow(oneOf(SHOWS, event.target.value) ?? show)}>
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
        {rows.length > 0 && <ProductsTable rows={rows} places={places} onStock={setStocking} onEdit={setEditing} />}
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

function ProductsTable({ rows, places, onStock, onEdit }: { rows: Product[]; places: Location[]; onStock: (product: Product) => void; onEdit: (product: Product) => void }) {
  const { nameOf } = useCommerce();
  return (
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
                <Button small variant="secondary" onClick={() => onStock(p)}>
                  Change stock
                </Button>
              )}
              <Button small variant="secondary" onClick={() => onEdit(p)}>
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
