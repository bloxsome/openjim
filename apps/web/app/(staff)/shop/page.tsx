'use client';

import Link from 'next/link';
import { useState } from 'react';
import { api, type Location, type Sale, type SalesSummary } from '@/lib/api';
import { PAID_WITH, SaleStatus } from '@/components/retail';
import { LocationSelect, useDeskLocation } from '@/components/schedule';
import { formatMoney, formatTime, todayIn } from '@/lib/format';
import { useLoad, useNewest } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { Button, Card, EmptyState, ErrorNote, Field, LinkButton, LoadError, Loading, PageHeader, Table, Td, Th } from '../../ui';

export default function SalesPage() {
  const { orgId } = useStaff();
  const locations = useLoad<Location[]>(() => api.GET('/v1/orgs/{orgId}/locations', { params: { path: { orgId } } }), [orgId]);
  const [location, choose] = useDeskLocation(locations.data);
  const [chosen, setDate] = useState<string>();
  if (!locations.data) return locations.error ? <LoadError error={locations.error} onRetry={locations.reload} /> : <Loading />;
  const date = chosen ?? todayIn(location?.timezone);
  return (
    <>
      <PageHeader title="Sales" subtitle="A day at the till" actions={<LinkButton href="/till">Open the till</LinkButton>} />
      {location ? (
        <div className="space-y-6">
          <div className="grid gap-4 sm:max-w-lg sm:grid-cols-2">
            <LocationSelect locations={locations.data} value={location.id} onChange={choose} />
            <Field label="Day" type="date" value={date} onChange={(event) => setDate(event.target.value || undefined)} />
          </div>
          <Summary locationId={location.id} date={date} />
          <Sales location={location} date={date} />
        </div>
      ) : (
        <EmptyState title="Add a location first" action={<LinkButton href="/settings">Open settings</LinkButton>}>
          Sales are made at a location.
        </EmptyState>
      )}
    </>
  );
}

function Summary({ locationId, date }: { locationId: string; date: string }) {
  const { orgId } = useStaff();
  const summary = useLoad<SalesSummary>(
    () => api.GET('/v1/orgs/{orgId}/sales/summary', { params: { path: { orgId }, query: { locationId, date } } }),
    [orgId, locationId, date],
  );
  const s = summary.data;
  if (!s) return summary.error ? <LoadError error={summary.error} onRetry={summary.reload} /> : <Loading />;
  const money = (amount: number) => formatMoney(amount, s.currency);
  return (
    <Card title="Summary">
      <div className="space-y-6">
        <dl className="grid grid-cols-2 gap-x-6 gap-y-5 sm:grid-cols-3 lg:grid-cols-6">
          {(
            [
              ['Sold', money(s.soldAmount), `in ${s.salesCount} ${s.salesCount === 1 ? 'sale' : 'sales'}`],
              ['Items sold', String(s.itemsSold)],
              ['Tax in it', money(s.taxAmount)],
              ['Discounts given', money(s.discountAmount)],
              ['Refunded', money(s.refundedAmount)],
              ['Not received yet', money(s.outstandingAmount)],
            ] as Array<[string, string, string?]>
          ).map(([term, value, detail]) => (
            <div key={term} className="min-w-0">
              <dt className="text-sm text-muted">{term}</dt>
              <dd className="font-display tabular-nums mt-0.5 text-2xl leading-tight break-words">
                {value}{' '}
                {detail && <span className="block font-sans text-xs font-normal tracking-normal text-muted [font-stretch:100%] [font-variation-settings:normal]">{detail}</span>}
              </dd>
            </div>
          ))}
        </dl>
        {s.byPayment.length > 0 && (
          <Table
            caption="By payment type"
            head={
              <>
                <Th>Paid with</Th>
                <Th>Sales</Th>
                <Th>Sold</Th>
                <Th>Refunded</Th>
                <Th>Left</Th>
              </>
            }
          >
            {s.byPayment.map((p) => (
              <tr key={p.type}>
                <Td className="font-medium">{PAID_WITH[p.type]}</Td>
                <Td>{p.salesCount}</Td>
                <Td>{money(p.soldAmount)}</Td>
                <Td>{money(p.refundedAmount)}</Td>
                <Td className="font-medium">{money(p.soldAmount - p.refundedAmount)}</Td>
              </tr>
            ))}
          </Table>
        )}
      </div>
    </Card>
  );
}

function Sales({ location, date }: { location: Location; date: string }) {
  const { orgId } = useStaff();
  const sales = useNewest<Sale>(
    (limit, offset) => api.GET('/v1/orgs/{orgId}/sales', { params: { path: { orgId }, query: { locationId: location.id, date, limit, offset } } }),
    [orgId, location.id, date],
  );
  return (
    <Card title="Sales">
      <ErrorNote>{sales.error}</ErrorNote>
      {!sales.data && !sales.error && <Loading />}
      {sales.data?.length === 0 && <p className="text-sm text-muted">Nothing was sold here on this day.</p>}
      {sales.rows.length > 0 && (
        <Table
          caption="Sales"
          head={
            <>
              <Th>Time</Th>
              <Th>What</Th>
              <Th>To</Th>
              <Th>By</Th>
              <Th>Amount</Th>
              <Th>Status</Th>
            </>
          }
        >
          {sales.rows.map((sale) => (
            <tr key={sale.id}>
              <Td className="whitespace-nowrap">{formatTime(sale.createdAt, location.timezone)}</Td>
              <Td>
                <Link href={`/shop/sales/${sale.id}`} className="font-medium text-brand-ink underline">
                  {sale.description}
                </Link>
              </Td>
              <Td>{sale.person?.name ?? <span className="text-muted">Walk-in</span>}</Td>
              <Td>{sale.soldBy ?? '—'}</Td>
              <Td className="whitespace-nowrap">{formatMoney(sale.amount, sale.currency)}</Td>
              <Td>
                <SaleStatus sale={sale} />
              </Td>
            </tr>
          ))}
        </Table>
      )}
      {sales.more && (
        <div className="mt-4">
          <Button small variant="secondary" disabled={sales.loading} onClick={sales.loadMore}>
            Load more
          </Button>
        </div>
      )}
    </Card>
  );
}
