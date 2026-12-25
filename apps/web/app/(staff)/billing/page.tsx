'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api, type Invoice } from '@/lib/api';
import { InvoiceActions, InvoicePerson, InvoiceStatus } from '@/components/billing';
import { HoldsCard } from '@/components/memberships';
import { usePersonNames } from '@/components/people';
import { formatDate, formatDateTime, formatMoney } from '@/lib/format';
import { useLoad } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { Button, Card, EmptyState, ErrorNote, Loading, Notice, PageHeader, Table, Tabs, Td, Th } from '../../ui';

const PAGE = 50;
type Status = Invoice['status'] | 'unexpected';
type Filter = Status | 'all';
// "Open" is the queue to work through: what has not been paid yet, failed charges included.
const FILTERS: ReadonlyArray<{ id: Filter; label: string }> = [
  { id: 'all', label: 'All invoices' },
  { id: 'open', label: 'Open' },
  { id: 'paid', label: 'Paid' },
  { id: 'void', label: 'Void' },
  { id: 'uncollectible', label: 'Uncollectible' },
  { id: 'unexpected', label: 'Paid after being called off' },
];
const EMPTY: Record<Status, [string, string]> = {
  open: ['Nothing to collect', 'Every invoice has been paid or called off.'],
  paid: ['No paid invoices', 'Choose another status to see other invoices.'],
  void: ['No void invoices', 'Choose another status to see other invoices.'],
  uncollectible: ['No uncollectible invoices', 'Choose another status to see other invoices.'],
  unexpected: ['No money to give back', 'Choose another status to see other invoices.'],
};
const query = (status: Status | '') => (status === 'unexpected' ? { unexpectedMoney: 'true' as const } : status ? { status } : {});

export default function BillingPage() {
  const { orgId, can, timezone } = useStaff();
  const [status, setStatus] = useState<Status | ''>('');
  const [offset, setOffset] = useState(0);

  // In the address, so the dashboard can link to ?status=open and a reload keeps the view.
  useEffect(() => {
    const wanted = new URLSearchParams(window.location.search).get('status');
    if (wanted && FILTERS.some((f) => f.id === wanted && f.id !== 'all')) setStatus(wanted as Status);
  }, []);
  const show = (next: Status | '') => {
    setStatus(next);
    setOffset(0);
    window.history.replaceState(null, '', next ? `?status=${next}` : window.location.pathname);
  };

  const invoices = useLoad<Invoice[]>(
    () => api.GET('/v1/orgs/{orgId}/invoices', { params: { path: { orgId }, query: { ...query(status), limit: PAGE, offset } } }),
    [orgId, status, offset],
  );
  const unexpected = useLoad<Invoice[]>(() => api.GET('/v1/orgs/{orgId}/invoices', { params: { path: { orgId }, query: query('unexpected') } }), [orgId]);
  const rows = invoices.data ?? [];
  const names = usePersonNames(rows.map((i) => i.personId));
  const failed = rows.filter((i) => i.status === 'open' && i.attemptCount > 0).length;

  return (
    <>
      <PageHeader title="Billing" subtitle="Invoices, newest first. Open ones are waiting to be paid." />
      {status !== 'unexpected' && !!unexpected.data?.length && (
        <div className="mb-6">
          <Notice tone="warning">
            Money has arrived for {unexpected.data.length === 1 ? 'an invoice that was' : 'invoices that were'} called off, so it is not owed. Refund it, or agree
            with the person what it is for.{' '}
            <button
              type="button"
              className="font-medium underline"
              onClick={() => show('unexpected')}
            >
              Show {unexpected.data.length === 1 ? 'it' : 'them'}
            </button>
          </Notice>
        </div>
      )}
      <HoldsCard />
      <Card>
        <Tabs tabs={FILTERS} value={status || 'all'} onChange={(next) => show(next === 'all' ? '' : next)} label="Status" />
        <ErrorNote>{invoices.error}</ErrorNote>
        {!invoices.data && !invoices.error && <Loading />}
        {invoices.data && rows.length === 0 && offset === 0 && (
          <EmptyState title={status ? EMPTY[status][0] : 'No invoices yet'}>
            {status
              ? EMPTY[status][1]
              : 'An invoice appears here when you sell a plan from a person’s page, when a member buys one, for every sale at the till, and each time a membership renews.'}
          </EmptyState>
        )}
        {status === 'open' && rows.length > 0 && (
          <p className="mb-3 text-sm text-muted">
            {failed > 0 ? (
              <>
                <span className="font-semibold text-danger">
                  {failed === 1 ? '1 payment failed.' : `${failed} payments failed.`}
                </span>{' '}
                Retry the charge once the member has sorted out their card, or mark the invoice paid if they pay you another way.
              </>
            ) : (
              'Not paid yet. Mark an invoice paid when the money reaches you another way.'
            )}
          </p>
        )}
        {invoices.data && rows.length === 0 && offset > 0 && <p className="text-sm text-muted">No more invoices.</p>}
        {rows.length > 0 && (
          <Table
            caption="Invoices"
            head={
              <>
                <Th>Invoice</Th>
                <Th>Person</Th>
                <Th className="sm:text-right">Amount</Th>
                <Th>Status</Th>
                <Th>Actions</Th>
              </>
            }
          >
            {rows.map((invoice) => (
              <tr key={invoice.id}>
                <Td>
                  <Link href={`/billing/${invoice.id}`} className="font-medium text-brand-ink underline">
                    {invoice.description}
                  </Link>
                  <span className="block text-xs text-muted">{formatDate(invoice.createdAt, timezone)}</span>
                </Td>
                <Td>
                  <InvoicePerson personId={invoice.personId} names={names} />
                  {invoice.payer && invoice.payer.personId !== invoice.personId && <span className="block text-xs text-muted">Paid by {invoice.payer.name}</span>}
                </Td>
                <Td className="tabular-nums whitespace-nowrap sm:text-right">{formatMoney(invoice.amount, invoice.currency)}</Td>
                <Td>
                  <InvoiceStatus invoice={invoice} />
                  {invoice.status === 'open' && invoice.attemptCount > 0 && (
                    <span className="mt-1 block text-xs text-muted">
                      Tried {invoice.attemptCount === 1 ? 'once' : `${invoice.attemptCount} times`}
                      {invoice.nextAttemptAt ? `, next try ${formatDateTime(invoice.nextAttemptAt, timezone)}` : ', no more tries planned'}
                    </span>
                  )}
                </Td>
                <Td>
                  <InvoiceActions
                    orgId={orgId}
                    invoice={invoice}
                    canManage={can('billing.manage')}
                    onChanged={() => {
                      invoices.reload();
                      unexpected.reload();
                    }}
                  />
                </Td>
              </tr>
            ))}
          </Table>
        )}
        {(offset > 0 || rows.length === PAGE) && (
          <div className="mt-4 flex items-center justify-between gap-2">
            <Button variant="secondary" small disabled={offset === 0 || invoices.loading} onClick={() => setOffset(Math.max(0, offset - PAGE))}>
              Previous
            </Button>
            <span className="text-sm text-muted">{rows.length > 0 ? `${offset + 1}–${offset + rows.length}` : ''}</span>
            <Button variant="secondary" small disabled={rows.length < PAGE || invoices.loading} onClick={() => setOffset(offset + PAGE)}>
              Next
            </Button>
          </div>
        )}
      </Card>
    </>
  );
}
