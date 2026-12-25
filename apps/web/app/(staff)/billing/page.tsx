'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api, type Invoice } from '@/lib/api';
import { InvoicePerson, InvoiceStatus } from '@/components/billing';
import { InvoiceActions } from '@/components/invoice-actions';
import { HoldsCard } from '@/components/membership-holds';
import { usePersonNames } from '@/components/people';
import { formatDate, formatMoney } from '@/lib/format';
import { useLoad } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { Button, Card, EmptyState, ErrorNote, Loading, Notice, PageHeader, Select, Table, Td, Th } from '../../ui';

const PAGE = 50;
type Status = Invoice['status'] | 'unexpected';
const STATUSES: Status[] = ['open', 'paid', 'void', 'uncollectible', 'unexpected'];
const query = (status: Status | '') => (status === 'unexpected' ? { unexpectedMoney: 'true' as const } : status ? { status } : {});

export default function BillingPage() {
  const { orgId, can, timezone } = useStaff();
  const [status, setStatus] = useState<Status | ''>('');
  const [offset, setOffset] = useState(0);

  // The dashboard links here with ?status=open.
  useEffect(() => {
    const wanted = new URLSearchParams(window.location.search).get('status');
    if (wanted && (STATUSES as string[]).includes(wanted)) setStatus(wanted as Status);
  }, []);

  const invoices = useLoad<Invoice[]>(
    () => api.GET('/v1/orgs/{orgId}/invoices', { params: { path: { orgId }, query: { ...query(status), limit: PAGE, offset } } }),
    [orgId, status, offset],
  );
  const unexpected = useLoad<Invoice[]>(() => api.GET('/v1/orgs/{orgId}/invoices', { params: { path: { orgId }, query: query('unexpected') } }), [orgId]);
  const rows = invoices.data ?? [];
  const names = usePersonNames(rows.map((i) => i.personId));

  return (
    <>
      <PageHeader title="Billing" subtitle="Invoices, newest first" />
      {status !== 'unexpected' && !!unexpected.data?.length && (
        <div className="mb-6">
          <Notice tone="warning">
            Money has arrived for {unexpected.data.length === 1 ? 'an invoice that was' : 'invoices that were'} called off, so it is not owed. Refund it, or agree
            with the person what it is for.{' '}
            <button
              type="button"
              className="font-medium underline"
              onClick={() => {
                setStatus('unexpected');
                setOffset(0);
              }}
            >
              Show {unexpected.data.length === 1 ? 'it' : 'them'}
            </button>
          </Notice>
        </div>
      )}
      <HoldsCard />
      <Card>
        <div className="mb-4 max-w-xs">
          <Select
            label="Status"
            value={status}
            onChange={(event) => {
              setStatus(event.target.value as Status | '');
              setOffset(0);
            }}
          >
            <option value="">All invoices</option>
            <option value="open">Open</option>
            <option value="paid">Paid</option>
            <option value="void">Void</option>
            <option value="uncollectible">Uncollectible</option>
            <option value="unexpected">Called off, but paid</option>
          </Select>
        </div>
        <ErrorNote>{invoices.error}</ErrorNote>
        {!invoices.data && !invoices.error && <Loading />}
        {invoices.data && rows.length === 0 && offset === 0 && (
          <EmptyState title={status === 'unexpected' ? 'No money to give back' : status ? `No ${status} invoices` : 'No invoices yet'}>
            {status
              ? 'Choose another status to see other invoices.'
              : 'An invoice appears here when you sell a plan from a person’s page, when a member buys one, for every sale at the till, and each time a membership renews.'}
          </EmptyState>
        )}
        {invoices.data && rows.length === 0 && offset > 0 && <p className="text-sm text-muted">No more invoices.</p>}
        {rows.length > 0 && (
          <Table
            caption="Invoices"
            head={
              <>
                <Th>Date</Th>
                <Th>Person</Th>
                <Th>For</Th>
                <Th>Amount</Th>
                <Th>Status</Th>
                <Th>Actions</Th>
              </>
            }
          >
            {rows.map((invoice) => (
              <tr key={invoice.id}>
                <Td className="whitespace-nowrap">{formatDate(invoice.createdAt, timezone)}</Td>
                <Td>
                  <InvoicePerson personId={invoice.personId} names={names} />
                </Td>
                <Td>
                  <Link href={`/billing/${invoice.id}`} className="font-medium text-brand underline">
                    {invoice.description}
                  </Link>
                </Td>
                <Td className="whitespace-nowrap">{formatMoney(invoice.amount, invoice.currency)}</Td>
                <Td>
                  <InvoiceStatus invoice={invoice} />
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
