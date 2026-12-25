'use client';

import { useState } from 'react';
import { api, failure, type Invoice, type InvoiceDetail, type Payment } from '@/lib/api';
import { formatDateTime, formatMoney, minorToInput, moneyHint, parseMoney, text } from '@/lib/format';
import { useLoad, useRequestId } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { ActionButton, Button, ErrorNote, Field, Form, Loading, Modal } from '@/app/ui';
import { paidThrough } from './billing';

function RefundForm({ orgId, payment, onDone }: { orgId: string; payment: Payment; onDone: () => void }) {
  const { timezone } = useStaff();
  const refundable = payment.amount - payment.refundedAmount;
  const request = useRequestId();
  return (
    <Form
      submit="Refund"
      busy="Refunding…"
      variant="danger"
      onSubmit={async (form) => {
        const amount = parseMoney(String(form.get('amount') ?? ''), payment.currency);
        if (amount === null || amount <= 0) return `Enter an amount greater than zero. ${moneyHint(payment.currency)}.`;
        if (amount > refundable) return `At most ${formatMoney(refundable, payment.currency)} of this payment can still be refunded.`;
        const reason = text(form, 'reason');
        const result = await api.POST('/v1/orgs/{orgId}/payments/{paymentId}/refund', {
          params: { path: { orgId, paymentId: payment.id } },
          body: { requestId: request.idFor(), amount, ...(reason ? { reason } : {}) },
        });
        request.settle(result);
        const message = failure(result, 'Could not refund the payment');
        if (message) return message;
        onDone();
      }}
    >
      <p className="text-sm text-muted">
        {paidThrough(payment)} payment of {formatMoney(payment.amount, payment.currency)} on {formatDateTime(payment.createdAt, timezone)}.{' '}
        {payment.refundedAmount > 0 && `${formatMoney(payment.refundedAmount, payment.currency)} already refunded. `}
        {payment.provider === 'manual' && 'This money was taken outside OpenJim, so the refund is only recorded here: hand the money back yourself.'}
      </p>
      <Field
        label={`Amount to refund (${payment.currency})`}
        name="amount"
        inputMode="decimal"
        required
        defaultValue={minorToInput(refundable, payment.currency)}
        hint={`Up to ${formatMoney(refundable, payment.currency)}`}
      />
      <Field label="Reason (optional)" name="reason" maxLength={200} />
    </Form>
  );
}

function RefundDialog({ orgId, invoiceId, onClose, onChanged }: { orgId: string; invoiceId: string; onClose: () => void; onChanged: () => void }) {
  const detail = useLoad<InvoiceDetail>(
    () => api.GET('/v1/orgs/{orgId}/invoices/{invoiceId}', { params: { path: { orgId, invoiceId } } }),
    [orgId, invoiceId],
  );
  const refundable = detail.data?.payments.filter((p) => p.status === 'succeeded' && p.refundedAmount < p.amount) ?? [];
  return (
    <Modal title="Refund" onClose={onClose}>
      {detail.error && <ErrorNote>{detail.error}</ErrorNote>}
      {!detail.data && !detail.error && <Loading />}
      {detail.data && refundable.length === 0 && (
        <div className="space-y-4">
          <p className="text-sm">There is no completed payment left to refund on this invoice.</p>
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
        </div>
      )}
      <div className="space-y-6">
        {refundable.map((payment) => (
          <RefundForm
            key={payment.id}
            orgId={orgId}
            payment={payment}
            onDone={() => {
              onChanged();
              onClose();
            }}
          />
        ))}
      </div>
    </Modal>
  );
}

/** Mark paid, retry and refund: the same actions on the person page, the invoice list and the invoice page. */
export function InvoiceActions({ orgId, invoice, canManage, onChanged }: { orgId: string; invoice: Invoice | InvoiceDetail; canManage: boolean; onChanged: () => void }) {
  const [dialog, setDialog] = useState<'paid' | 'refund'>();
  const refundable = (invoice.status === 'paid' && invoice.amount > 0) || invoice.unexpectedAmount > 0;
  // Render nothing at all when there is nothing to do, so the table cell stays empty.
  if (!canManage || (invoice.status !== 'open' && !refundable)) return null;
  const path = { orgId, invoiceId: invoice.id };
  return (
    <span className="inline-flex flex-wrap items-start gap-2">
      {invoice.status === 'open' && (
        <>
          <Button small variant="secondary" onClick={() => setDialog('paid')}>
            Mark paid
          </Button>
          {(invoice.subscriptionId !== null || invoice.collectOnRenewal) && (
            <ActionButton
              busy="Charging…"
              onAction={async () => {
                const result = await api.POST('/v1/orgs/{orgId}/invoices/{invoiceId}/retry', { params: { path } });
                const message = failure(result, 'Could not retry the charge');
                if (message) return message;
                onChanged();
                const after = result.data;
                if (after && after.status === 'open') {
                  const last = [...after.payments].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
                  if (last?.status === 'pending') return;
                  return `The charge did not go through${last?.failureReason ? `: ${last.failureReason.replaceAll('_', ' ')}` : ''}.`;
                }
              }}
            >
              Retry charge
            </ActionButton>
          )}
        </>
      )}
      {refundable && (
        <Button small variant="danger" onClick={() => setDialog('refund')}>
          Refund
        </Button>
      )}
      {dialog === 'paid' && (
        <Modal title="Mark invoice paid" onClose={() => setDialog(undefined)}>
          <Form
            submit="Mark paid"
            onCancel={() => setDialog(undefined)}
            onSubmit={async (form) => {
              const note = text(form, 'note');
              const result = await api.POST('/v1/orgs/{orgId}/invoices/{invoiceId}/mark-paid', {
                params: { path },
                body: note ? { note } : {},
              });
              const message = failure(result, 'Could not mark the invoice paid');
              if (message) return message;
              setDialog(undefined);
              onChanged();
            }}
          >
            <p className="text-sm">
              Record that {formatMoney(invoice.amount, invoice.currency)} for “{invoice.description}” was paid outside OpenJim (cash or bank transfer). No card
              is charged.
            </p>
            <Field label="Note (optional)" name="note" maxLength={200} placeholder="e.g. cash at front desk" />
          </Form>
        </Modal>
      )}
      {dialog === 'refund' && <RefundDialog orgId={orgId} invoiceId={invoice.id} onClose={() => setDialog(undefined)} onChanged={onChanged} />}
    </span>
  );
}
