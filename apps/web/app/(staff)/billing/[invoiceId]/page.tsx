'use client';

import { ChevronLeft } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import type { ReactNode } from 'react';
import { api, type InvoiceDetail } from '@/lib/api';
import { InvoiceBreakdown, InvoicePerson, InvoiceStatus, paidThrough, PaymentStatus } from '@/components/billing';
import { InvoiceActions } from '@/components/invoice-actions';
import { usePersonNames } from '@/components/people';
import { formatDateTime, formatMoney } from '@/lib/format';
import { useLoad } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { Card, Details, ErrorNote, LinkButton, LoadError, Loading, Notice, PageHeader, Table, Td, Th } from '../../../ui';

export default function InvoicePage() {
  const { invoiceId } = useParams<{ invoiceId: string }>();
  const { orgId, can, timezone } = useStaff();
  const invoice = useLoad<InvoiceDetail>(
    () => api.GET('/v1/orgs/{orgId}/invoices/{invoiceId}', { params: { path: { orgId, invoiceId } } }),
    [orgId, invoiceId],
  );
  const names = usePersonNames(invoice.data ? [invoice.data.personId] : []);

  if (!invoice.data && invoice.error) {
    return (
      <>
        <PageHeader title="Invoice" actions={<LinkButton href="/billing">Back to billing</LinkButton>} />
        <ErrorNote>{invoice.error}</ErrorNote>
      </>
    );
  }
  if (!invoice.data) return <Loading />;
  const i = invoice.data;

  return (
    <>
      <p className="mb-3 text-sm">
        <Link href="/billing" className="-ml-1 inline-flex items-center gap-0.5 rounded-md font-medium text-muted hover:text-text coarse:min-h-11">
          <ChevronLeft aria-hidden size={16} strokeWidth={1.75} />
          Billing
        </Link>
      </p>
      <PageHeader
        title={`${i.description} · ${formatMoney(i.amount, i.currency)}`}
        subtitle={<InvoiceStatus invoice={i} />}
        actions={<InvoiceActions orgId={orgId} invoice={i} canManage={can('billing.manage')} onChanged={invoice.reload} />}
      />
      <div className="space-y-6">
        <LoadError error={invoice.error} onRetry={invoice.reload} />
        {i.unexpectedAmount > 0 && (
          <Notice tone="warning">
            {formatMoney(i.unexpectedAmount, i.currency)} arrived after this invoice was called off, so the money is not owed. Refund it, or agree with the person what it is for.
          </Notice>
        )}
        <Card title="Invoice">
          <Details
            items={[
              ['Person', <InvoicePerson key="p" personId={i.personId} names={names} />],
              ...(i.payer ? ([['Paid by', <InvoicePerson key="b" personId={i.payer.personId} names={new Map([[i.payer.personId, i.payer.name]])} />]] as Array<[string, ReactNode]>) : []),
              ...(i.saleId && can('retail.sell')
                ? ([
                    [
                      'Sold at the till',
                      <Link key="s" href={`/shop/sales/${i.saleId}`} className="text-brand-ink underline">
                        Open the sale
                      </Link>,
                    ],
                  ] as Array<[string, ReactNode]>)
                : []),
              ['Created', formatDateTime(i.createdAt, timezone)],
              ['Paid', i.paidAt ? formatDateTime(i.paidAt, timezone) : 'Not paid'],
              ['Charge attempts', String(i.attemptCount)],
              ['Next automatic attempt', i.nextAttemptAt ? formatDateTime(i.nextAttemptAt, timezone) : i.status === 'open' && i.collectOnRenewal ? 'With the next renewal' : 'None scheduled'],
            ]}
          />
        </Card>
        <Card title="What was sold">
          <InvoiceBreakdown invoice={i} />
        </Card>
        <Card title="Payments">
          {i.payments.length === 0 ? (
            <p className="text-sm text-muted">
              No payment has been attempted for this invoice.{i.status === 'open' && ' Use “Mark paid” if the money was taken outside OpenJim.'}
            </p>
          ) : (
            <Table
              caption="Payments"
              head={
                <>
                  <Th>When</Th>
                  <Th>Through</Th>
                  <Th>Amount</Th>
                  <Th>Refunded</Th>
                  <Th>Status</Th>
                </>
              }
            >
              {i.payments.map((p) => (
                <tr key={p.id}>
                  <Td className="whitespace-nowrap">{formatDateTime(p.createdAt, timezone)}</Td>
                  <Td>{paidThrough(p)}</Td>
                  <Td>{formatMoney(p.amount, p.currency)}</Td>
                  <Td>{p.refundedAmount > 0 ? formatMoney(p.refundedAmount, p.currency) : '—'}</Td>
                  <Td>
                    <PaymentStatus payment={p} />
                    {p.failureReason && <span className="mt-1 block text-xs text-danger">{p.failureReason.replaceAll('_', ' ')}</span>}
                  </Td>
                </tr>
              ))}
            </Table>
          )}
        </Card>
      </div>
    </>
  );
}
