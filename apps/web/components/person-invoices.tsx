'use client';

import { api, type Invoice } from '@/lib/api';
import { formatDate, formatMoney } from '@/lib/format';
import { useLoad } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { Card, EmptyState, ErrorNote, Loading, RowLink, Table, Td, Th } from '@/app/ui';
import { InvoiceStatus } from './billing';
import { InvoiceActions } from './invoice-actions';

export function InvoicesTab({ personId }: { personId: string }) {
  const { orgId, can, timezone } = useStaff();
  const invoices = useLoad<Invoice[]>(
    () => api.GET('/v1/orgs/{orgId}/people/{personId}/invoices', { params: { path: { orgId, personId } } }),
    [orgId, personId],
  );
  return (
    <Card title="Invoices">
      <ErrorNote>{invoices.error}</ErrorNote>
      {!invoices.data && !invoices.error && <Loading />}
      {invoices.data?.length === 0 && <EmptyState title="No invoices yet">An invoice is created whenever a plan is sold or a membership renews.</EmptyState>}
      {invoices.data && invoices.data.length > 0 && (
        <Table
          caption="Invoices"
          head={
            <>
              <Th>Date</Th>
              <Th>For</Th>
              <Th>Amount</Th>
              <Th>Status</Th>
              <Th>Actions</Th>
            </>
          }
        >
          {invoices.data.map((invoice) => (
            <tr key={invoice.id}>
              <Td className="whitespace-nowrap">{formatDate(invoice.createdAt, timezone)}</Td>
              <Td>
                <RowLink href={`/billing/${invoice.id}`} className="text-brand-ink underline">
                  {invoice.description}
                </RowLink>
                {invoice.personId !== personId && <span className="block text-xs text-muted">For {invoice.personName}</span>}
                {invoice.payer && invoice.payer.personId !== personId && <span className="block text-xs text-muted">Paid by {invoice.payer.name}</span>}
              </Td>
              <Td>{formatMoney(invoice.amount, invoice.currency)}</Td>
              <Td>
                <InvoiceStatus invoice={invoice} />
              </Td>
              <Td>
                <InvoiceActions orgId={orgId} invoice={invoice} canManage={can('billing.manage')} onChanged={invoices.reload} />
              </Td>
            </tr>
          ))}
        </Table>
      )}
    </Card>
  );
}
