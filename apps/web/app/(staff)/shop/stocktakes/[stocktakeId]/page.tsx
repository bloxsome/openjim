'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useRef, useState } from 'react';
import { api, failure, type Product, type StocktakeDetail } from '@/lib/api';
import { useCommerce } from '@/components/commerce';
import { byCode, ScanBar, variantLabel } from '@/components/retail';
import { formatDateTime } from '@/lib/format';
import { useLoad, type Loaded } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { ActionButton, Card, Checkbox, ErrorNote, Field, LoadError, Loading, Notice, PageHeader, Table, Td, Th } from '../../../../ui';

type Count = StocktakeDetail['counts'][number];
const difference = (c: Count) => c.counted - c.expected;
const signed = (n: number) => (n > 0 ? `+${n}` : n < 0 ? `−${-n}` : '0');
const countOf = (from: StocktakeDetail, variantId: string) => from.counts.find((c) => c.variantId === variantId)?.counted ?? 0;

type Write = (variantId: string, counted: number | null) => Promise<string | undefined>;

/** Counts are written one after the other, each on top of the last, so that no scan is lost however quickly they come. */
function useCountWriter(path: { orgId: string; stocktakeId: string }, stocktake: Loaded<StocktakeDetail>) {
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const written = useRef<StocktakeDetail>(undefined);
  const [waiting, setWaiting] = useState(0);

  const send: Write = async (variantId, counted) => {
    try {
      const result = await api.PUT('/v1/orgs/{orgId}/stocktakes/{stocktakeId}/counts/{variantId}', { params: { path: { ...path, variantId } }, body: { counted } });
      if (result.data) {
        written.current = result.data;
        stocktake.set(result.data);
      }
      return failure(result, 'Could not write this down');
    } catch {
      return 'Could not reach the server. Try again.';
    }
  };

  function inTurn<T>(job: () => Promise<T>): Promise<T> {
    setWaiting((n) => n + 1);
    const done = queue.current.then(job).finally(() => setWaiting((n) => n - 1));
    queue.current = done.catch(() => {});
    return done;
  }

  const write: Write = (variantId, counted) => inTurn(() => send(variantId, counted));
  /** One more than the count that stands when its turn comes. */
  const addOne = (variantId: string) =>
    inTurn(async () => {
      const counted = countOf(written.current ?? stocktake.data!, variantId) + 1;
      return { counted, error: await send(variantId, counted) };
    });
  return { waiting, write, addOne };
}

export default function StocktakePage() {
  const { stocktakeId } = useParams<{ stocktakeId: string }>();
  const { orgId, timezone } = useStaff();
  const { countedElsewhere, nameOf } = useCommerce();
  const path = { orgId, stocktakeId };
  const stocktake = useLoad<StocktakeDetail>(() => api.GET('/v1/orgs/{orgId}/stocktakes/{stocktakeId}', { params: { path } }), [orgId, stocktakeId]);
  const products = useLoad<Product[]>(() => api.GET('/v1/orgs/{orgId}/products', { params: { path: { orgId } } }), [orgId]);
  const [q, setQ] = useState('');
  const [uncounted, setUncounted] = useState(false);
  const [scan, setScan] = useState<{ said?: string; error?: string }>({});
  const counter = useCountWriter(path, stocktake);

  const s = stocktake.data;
  if (!s || !products.data) {
    const failed = stocktake.error ? stocktake : products;
    return failed.error ? <LoadError error={failed.error} onRetry={failed.reload} /> : <Loading />;
  }
  const open = s.status === 'open';
  const counts = new Map(s.counts.map((c) => [c.variantId, c]));
  const elsewhere = open ? products.data.find((p) => p.trackStock && p.active && countedElsewhere(p, s.location.id))?.keptIn : undefined;
  const items = products.data.flatMap((p) =>
    p.variants
      .filter((v) => counts.has(v.id) || (p.trackStock && p.active && v.active && !countedElsewhere(p, s.location.id)))
      .map((v) => ({ id: v.id, name: variantLabel(p, v), sku: v.sku, barcode: v.barcode })),
  );
  const search = q.trim().toLowerCase();
  const rows = items.filter((i) => (open ? !uncounted || !counts.has(i.id) : counts.has(i.id)) && `${i.name} ${i.sku ?? ''} ${i.barcode ?? ''}`.toLowerCase().includes(search));
  const off = s.counts.filter((c) => difference(c) !== 0).length;

  async function scanned(code: string) {
    const item = byCode(items, code);
    if (!item) return setScan({ error: `No counted product has the code ${code.slice(0, 30)}.` });
    const { counted, error } = await counter.addOne(item.id);
    setScan(error ? { error: `${item.name} was not counted. ${error}` } : { said: `${item.name}: ${counted}` });
  }

  const end = (verb: 'finish' | 'cancel') => async () => {
    const result =
      verb === 'finish'
        ? await api.POST('/v1/orgs/{orgId}/stocktakes/{stocktakeId}/finish', { params: { path } })
        : await api.POST('/v1/orgs/{orgId}/stocktakes/{stocktakeId}/cancel', { params: { path } });
    const message = failure(result, 'Could not end the stocktake');
    if (message) return message;
    stocktake.reload();
  };

  return (
    <>
      <p className="mb-2 text-sm">
        <Link href="/shop/stocktakes" className="text-brand-ink underline">
          ← Stocktakes
        </Link>
      </p>
      <PageHeader
        title={`Stocktake at ${s.location.name}`}
        subtitle={`Started ${formatDateTime(s.createdAt, timezone)}${s.startedBy ? ` by ${s.startedBy}` : ''}. ${s.counts.length} counted${off ? `, ${off} not as expected` : ''}.`}
        actions={
          open && (
            <>
              <ActionButton
                small={false}
                confirm={{ title: 'Cancel this stocktake?', body: 'The counts are dropped and the stock stays as it is.', action: 'Cancel the stocktake' }}
                onAction={end('cancel')}
              >
                Cancel
              </ActionButton>
              <ActionButton
                variant="primary"
                small={false}
                disabled={s.counts.length === 0 || counter.waiting > 0}
                confirm={{
                  title: 'Finish this stocktake?',
                  body: `${off === 0 ? 'Everything counted is as expected, so nothing changes.' : `The stock of ${off} ${off === 1 ? 'item' : 'items'} is corrected.`} ${
                    items.length > counts.size ? `${items.length - counts.size} not counted ${items.length - counts.size === 1 ? 'stays' : 'stay'} as before.` : ''
                  }`,
                  action: 'Finish and correct the stock',
                }}
                onAction={end('finish')}
              >
                Finish
              </ActionButton>
            </>
          )
        }
      />
      <div className="space-y-6">
        <LoadError error={stocktake.error} onRetry={stocktake.reload} />
        {!open && <Notice>{s.status === 'finished' ? 'This stocktake is finished. The differences are in the stock history.' : 'This stocktake was canceled. It changed nothing.'}</Notice>}
        {elsewhere && <Notice>What is kept in {nameOf(elsewhere)} is counted there, and is not on this list.</Notice>}
        <Card>
          {open && (
            <div className="mb-4 space-y-4">
              <Field label="Find a product" type="search" value={q} maxLength={100} autoComplete="off" onChange={(event) => setQ(event.target.value)} />
              <Checkbox label="Only what is not counted yet" checked={uncounted} onChange={(event) => setUncounted(event.target.checked)} />
              <ScanBar active onCode={(code) => void scanned(code)}>
                Each scan of a product counts one more.
              </ScanBar>
              <ErrorNote>{scan.error}</ErrorNote>
              {scan.said && (
                <p role="status" className="text-lg font-medium">
                  {scan.said}
                </p>
              )}
            </div>
          )}
          {rows.length === 0 ? (
            <p className="text-sm text-muted">{open ? 'Nothing left to count here.' : 'Nothing was counted.'}</p>
          ) : (
            <CountsTable rows={rows} counts={counts} onWrite={open ? counter.write : undefined} />
          )}
        </Card>
      </div>
    </>
  );
}

function CountsTable({ rows, counts, onWrite }: { rows: Array<{ id: string; name: string }>; counts: Map<string, Count>; onWrite: Write | undefined }) {
  return (
    <Table
      caption="Counts"
      head={
        <>
          <Th>Product</Th>
          <Th>Counted</Th>
          <Th>Expected</Th>
          <Th>Difference</Th>
        </>
      }
    >
      {rows.map((item) => {
        const count = counts.get(item.id);
        return (
          <tr key={item.id}>
            <Td className="font-medium">{item.name}</Td>
            <Td>{onWrite ? <CountBox key={count?.counted ?? ''} name={item.name} counted={count?.counted} onWrite={(n) => onWrite(item.id, n)} /> : count?.counted}</Td>
            <Td>{count ? count.expected : '—'}</Td>
            <Td className={count && difference(count) !== 0 ? 'font-medium text-danger' : ''}>{count ? signed(difference(count)) : '—'}</Td>
          </tr>
        );
      })}
    </Table>
  );
}

/** Saved when it is left, or on Enter. Emptying it takes the count back. */
function CountBox({ name, counted, onWrite }: { name: string; counted: number | undefined; onWrite: (counted: number | null) => Promise<string | undefined> }) {
  const [error, setError] = useState<string>();
  async function save(typed: string) {
    const before = counted === undefined ? '' : String(counted);
    if (typed.trim() === before) return setError(undefined);
    if (!/^\d{0,6}$/.test(typed.trim())) return setError('Enter a whole number');
    setError(await onWrite(typed.trim() === '' ? null : Number(typed)));
  }
  return (
    <>
      <input
        aria-label={`Counted: ${name}`}
        inputMode="numeric"
        autoComplete="off"
        defaultValue={counted}
        onBlur={(event) => void save(event.target.value)}
        onKeyDown={(event) => event.key === 'Enter' && event.currentTarget.blur()}
        className="w-24 rounded-md border border-border bg-surface px-3 py-1.5 text-base outline-none focus:border-brand-ink focus:ring-2 focus:ring-brand-ink/30"
      />
      {error && (
        <span role="alert" className="block text-xs text-danger">
          {error}
        </span>
      )}
    </>
  );
}
