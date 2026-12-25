'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { api, failure, type SaleDetail, type TillCustomer } from '@/lib/api';
import { ReceiptForm } from '@/components/retail';
import { formatDate, formatMoney } from '@/lib/format';
import { useStaff } from '@/lib/session';
import { ActionButton, Button, ErrorNote } from '../../ui';

const LOOK_EVERY_MS = 2000;

/** What became of the sale: it waits for the card, went through, or did not. */
export function Outcome({
  sale,
  customer,
  onChange,
  onNew,
  onBack,
}: {
  sale: SaleDetail;
  customer: TillCustomer | undefined;
  onChange: (sale: SaleDetail) => void;
  onNew: () => void;
  onBack: () => void;
}) {
  const { orgId, timezone } = useStaff();
  const path = { orgId, saleId: sale.id };
  const waiting = sale.status === 'at_reader';
  const [looks, setLooks] = useState(0);
  const [problem, setProblem] = useState<string>();
  const latest = useRef(onChange);
  latest.current = onChange;
  const id = sale.id;

  useEffect(() => {
    if (!waiting) return;
    let stopped = false;
    const timer = setTimeout(async () => {
      const result = await api.POST('/v1/orgs/{orgId}/sales/{saleId}/refresh', { params: { path: { orgId, saleId: id } } }).catch(() => undefined);
      if (stopped) return;
      setProblem(!result ? 'Could not reach the server. Still trying…' : failure(result, 'Could not ask how the payment is going'));
      if (result?.data && result.data.status !== 'at_reader') latest.current(result.data);
      else setLooks((n) => n + 1);
    }, LOOK_EVERY_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [waiting, looks, orgId, id]);

  const amount = formatMoney(sale.amount, sale.currency);
  if (waiting) {
    return (
      <div className="space-y-4">
        <h2 className="text-lg font-semibold">{amount} at the card reader</h2>
        <p role="status" className="text-sm">
          Waiting for the card…
        </p>
        <ErrorNote>{problem}</ErrorNote>
        <ActionButton
          small={false}
          busy="Canceling…"
          onAction={async () => {
            const result = await api.POST('/v1/orgs/{orgId}/sales/{saleId}/cancel-payment', { params: { path } });
            const message = failure(result, 'Could not cancel the payment');
            if (message) return message;
            onChange(result.data!);
          }}
        >
          Cancel the payment
        </ActionButton>
      </div>
    );
  }
  if (sale.status === 'void') {
    return (
      <div className="space-y-4">
        <h2 className="text-lg font-semibold">Not sold</h2>
        <ErrorNote>{sale.problem ?? 'The payment did not go through'}</ErrorNote>
        <div className="flex flex-wrap gap-2">
          <Button onClick={onBack}>Pay another way</Button>
          <Button variant="secondary" onClick={onNew}>
            New sale
          </Button>
        </div>
      </div>
    );
  }
  return (
    <div className="space-y-4">
      <div role="status">
        <h2 className="text-lg font-semibold">Sold for {amount}</h2>
        <p className="mt-1 text-sm">
          {sale.status === 'on_account'
            ? `It is on ${customer?.firstName ?? 'the member'}’s account${customer?.nextRenewal ? ` and will be charged${customer.renewalPaidBy ? ` to ${customer.renewalPaidBy}` : ''} on ${formatDate(customer.nextRenewal, timezone)}` : ''}.`
            : sale.status === 'settling'
              ? 'The payment is on its way. It can still fail; the sale then shows as unpaid.'
              : sale.status === 'paid'
                ? 'Paid.'
                : 'It has not been paid.'}
        </p>
      </div>
      <Button onClick={onNew}>New sale</Button>
      {sale.status === 'paid' && sale.amount > 0 && <ReceiptForm saleId={sale.id} email={customer?.email} />}
      <p className="text-sm">
        <Link href={`/shop/sales/${sale.id}`} className="text-brand-ink underline">
          Open the sale
        </Link>
      </p>
    </div>
  );
}
