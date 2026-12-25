'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api, type Location, type Product, type StockMovement } from '@/lib/api';
import { useCommerce } from '@/components/commerce';
import { variantLabel } from '@/components/retail';
import { formatDateTime } from '@/lib/format';
import { useLoad, useNewest } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { Button, Card, ErrorNote, Loading, PageHeader, Select, Table, Td, Th } from '../../../ui';

const KINDS: Record<StockMovement['kind'], string> = { received: 'Received', sold: 'Sold', returned: 'Returned', adjusted: 'Corrected', transferred: 'Moved' };

export default function StockHistoryPage() {
  const { orgId, timezone } = useStaff();
  const { nameOf } = useCommerce();
  const path = { orgId };
  const products = useLoad<Product[]>(() => api.GET('/v1/orgs/{orgId}/products', { params: { path } }), [orgId]);
  const locations = useLoad<Location[]>(() => api.GET('/v1/orgs/{orgId}/locations', { params: { path } }), [orgId]);
  const [variantId, setVariantId] = useState('');
  const [locationId, setLocationId] = useState('');
  const [productId, setProductId] = useState<string | null>();
  // The product list links here with ?productId=; a product with one variant then needs no further choice.
  useEffect(() => setProductId(new URLSearchParams(window.location.search).get('productId')), []);
  const counted = (products.data ?? []).filter((p) => p.trackStock);
  useEffect(() => {
    const variant = products.data?.find((p) => p.id === productId)?.variants[0];
    if (variant) setVariantId(variant.id);
  }, [products.data, productId]);

  const movements = useNewest<StockMovement>(
    (limit, offset) =>
      api.GET('/v1/orgs/{orgId}/stock-movements', { params: { path, query: { ...(variantId ? { variantId } : {}), ...(locationId ? { locationId } : {}), limit, offset } } }),
    [orgId, variantId, locationId],
  );
  return (
    <>
      <PageHeader title="Stock history" subtitle="Everything that changed the stock, newest first. What is on hand is the sum of it." />
      <Card>
        <div className="mb-4 grid gap-4 sm:max-w-lg sm:grid-cols-2">
          <Select label="Product" value={variantId} onChange={(event) => setVariantId(event.target.value)}>
            <option value="">All</option>
            {counted.flatMap((p) =>
              p.variants.map((v) => (
                <option key={v.id} value={v.id}>
                  {variantLabel(p, v)}
                </option>
              )),
            )}
          </Select>
          <Select label="Location" value={locationId} onChange={(event) => setLocationId(event.target.value)}>
            <option value="">All</option>
            {(locations.data ?? []).map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </Select>
        </div>
        <ErrorNote>{movements.error}</ErrorNote>
        {!movements.data && !movements.error && <Loading />}
        {movements.data?.length === 0 && <p className="text-sm text-muted">Nothing has changed the stock yet.</p>}
        {movements.rows.length > 0 && (
          <Table
            caption="Stock movements"
            head={
              <>
                <Th>When</Th>
                <Th>Product</Th>
                <Th>What</Th>
                <Th>Change</Th>
                <Th>Location</Th>
                <Th>By</Th>
              </>
            }
          >
            {movements.rows.map((m) => (
              <tr key={m.id}>
                <Td className="whitespace-nowrap">{formatDateTime(m.createdAt, timezone)}</Td>
                <Td>{m.variantName ? `${m.productName} (${m.variantName})` : m.productName}</Td>
                <Td>
                  {m.saleId ? (
                    <Link href={`/shop/sales/${m.saleId}`} className="text-brand-ink underline">
                      {KINDS[m.kind]}
                    </Link>
                  ) : (
                    KINDS[m.kind]
                  )}
                  {m.reason && <span className="block text-xs text-muted">{m.reason}</span>}
                </Td>
                <Td className="font-medium">{m.quantity > 0 ? `+${m.quantity}` : `−${-m.quantity}`}</Td>
                <Td>{m.location.name}</Td>
                <Td>{m.source ? nameOf(m.source) : (m.by ?? 'OpenJim')}</Td>
              </tr>
            ))}
          </Table>
        )}
        {movements.more && (
          <div className="mt-4">
            <Button small variant="secondary" disabled={movements.loading} onClick={movements.loadMore}>
              Load more
            </Button>
          </div>
        )}
      </Card>
    </>
  );
}
