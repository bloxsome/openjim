'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { api, failure, type SaleDetail } from '@/lib/api';
import { PAID_WITH, ReceiptForm, SaleStatus } from '@/components/retail';
import { formatDateTime, formatMoney, moneyHint, parseMoney, text, wholeNumber } from '@/lib/format';
import { useLoad, useRequestId } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { ActionButton, Button, Card, Checkbox, Details, Field, Form, LoadError, Loading, Modal, Notice, PageHeader, Table, Td, Th } from '../../../../ui';

/** What to tell the person at the counter after a return: whether money goes back, and who has to hand it over. */
function takenBack(before: SaleDetail, now: SaleDetail): string {
  if (now.status === 'void') return 'Taken back. Nothing had been paid, so the sale is called off.';
  const back = now.refundedAmount - before.refundedAmount;
  if (back === 0) return 'Taken back. No money is given back.';
  const money = formatMoney(back, before.currency);
  if (before.paidWith === 'cash' || before.paidWith === 'terminal') {
    return `Taken back. Give back ${money} yourself: it was paid ${before.paidWith === 'cash' ? 'in cash' : 'on a card terminal'}, outside OpenJim.`;
  }
  return `Taken back. ${money} is on its way back to the card.`;
}

export default function SalePage() {
  const { saleId } = useParams<{ saleId: string }>();
  const { orgId, can, timezone } = useStaff();
  const sale = useLoad<SaleDetail>(() => api.GET('/v1/orgs/{orgId}/sales/{saleId}', { params: { path: { orgId, saleId } } }), [orgId, saleId]);
  const [returning, setReturning] = useState(false);
  const [done, setDone] = useState<string>();
  // Also without an answer something may have come back.
  const stopReturning = () => {
    setReturning(false);
    sale.reload();
  };
  const s = sale.data;
  if (!s) return sale.error ? <LoadError error={sale.error} onRetry={sale.reload} /> : <Loading />;
  const money = (amount: number) => formatMoney(amount, s.currency);
  const returnable = ['paid', 'on_account', 'unpaid', 'written_off'].includes(s.status) && s.lines.some((l) => l.returnedQuantity < l.quantity);
  return (
    <>
      <p className="mb-2 text-sm">
        <Link href="/shop" className="text-brand-ink underline">
          ← Sales
        </Link>
      </p>
      <PageHeader
        title={`${s.description} · ${money(s.amount)}`}
        subtitle={<SaleStatus sale={s} />}
        actions={
          returnable ? (
            <Button onClick={() => setReturning(true)}>Take back</Button>
          ) : (
            s.status === 'at_reader' && (
              <ActionButton
                small={false}
                busy="Canceling…"
                onAction={async () => {
                  const result = await api.POST('/v1/orgs/{orgId}/sales/{saleId}/cancel-payment', { params: { path: { orgId, saleId } } });
                  const message = failure(result, 'Could not cancel the payment');
                  if (message) return message;
                  sale.set(result.data!);
                }}
              >
                Cancel the payment
              </ActionButton>
            )
          )
        }
      />
      <div className="space-y-6">
        {done && (
          <div role="status">
            <Notice tone="success">{done}</Notice>
          </div>
        )}
        {s.problem && s.status !== 'paid' && <Notice tone="warning">{s.problem}</Notice>}
        <Card title="Sale">
          <Details
            items={[
              [
                'Sold to',
                s.person && can('people.read') ? (
                  <Link key="p" href={`/people/${s.person.id}`} className="text-brand-ink underline">
                    {s.person.name}
                  </Link>
                ) : (
                  (s.person?.name ?? 'Walk-in')
                ),
              ],
              ['Sold by', s.soldBy ?? '—'],
              ['When', formatDateTime(s.createdAt, timezone)],
              ['Location', s.location.name],
              ['Paid with', s.paidWith ? PAID_WITH[s.paidWith] : 'Nothing to pay'],
              ['Refunded', money(s.refundedAmount)],
              ...(can('billing.read')
                ? ([
                    [
                      'Invoice',
                      <Link key="i" href={`/billing/${s.invoiceId}`} className="text-brand-ink underline">
                        Open the invoice
                      </Link>,
                    ],
                  ] as Array<[string, React.ReactNode]>)
                : []),
            ]}
          />
        </Card>
        <Items sale={s} />
        {s.status === 'paid' && s.amount > 0 && (
          <Card title="Receipt">
            <div className="max-w-sm">
              <ReceiptForm saleId={s.id} />
            </div>
          </Card>
        )}
      </div>
      {returning && (
        <Modal title="Take back" onClose={stopReturning}>
          <ReturnForm
            sale={s}
            onCancel={stopReturning}
            onDone={(now) => {
              setDone(takenBack(s, now));
              setReturning(false);
              sale.set(now);
            }}
          />
        </Modal>
      )}
    </>
  );
}

function Items({ sale: s }: { sale: SaleDetail }) {
  const money = (amount: number) => formatMoney(amount, s.currency);
  return (
    <Card title="Items">
      <Table
        caption="Items"
        head={
          <>
            <Th>Item</Th>
            <Th>Quantity</Th>
            <Th>Price</Th>
            <Th>Discount</Th>
            <Th>Amount</Th>
            <Th>Returned</Th>
          </>
        }
      >
        {s.lines.map((line) => (
          <tr key={line.id}>
            <Td className="font-medium">{line.description}</Td>
            <Td>{line.quantity}</Td>
            <Td>{money(line.unitAmount)}</Td>
            <Td>
              {line.discountAmount > 0 ? money(line.discountAmount) : '—'}
              {line.discountReason && <span className="block text-xs text-muted">{line.discountReason}</span>}
            </Td>
            <Td>{money(line.amount)}</Td>
            <Td>{line.returnedQuantity || '—'}</Td>
          </tr>
        ))}
      </Table>
      {s.taxAmount > 0 && <p className="mt-3 text-sm text-muted">Amounts include {money(s.taxAmount)} tax.</p>}
    </Card>
  );
}

function ReturnForm({ sale, onCancel, onDone }: { sale: SaleDetail; onCancel: () => void; onDone: (sale: SaleDetail) => void }) {
  const { orgId } = useStaff();
  const request = useRequestId();
  const open = sale.lines.filter((l) => l.returnedQuantity < l.quantity);
  const paid = sale.status === 'paid';
  return (
    <Form
      submit={paid && sale.amount > 0 ? 'Take back and refund' : 'Take back'}
      busy="Taking back…"
      onCancel={onCancel}
      onSubmit={async (form) => {
        const lines = open.map((l) => ({ lineId: l.id, quantity: wholeNumber(form, `quantity-${l.id}`) ?? 0, restock: form.get(`restock-${l.id}`) === 'on' }));
        const wrong = open.find((l, i) => !(lines[i]!.quantity >= 0 && lines[i]!.quantity <= l.quantity - l.returnedQuantity));
        if (wrong) return `Of ${wrong.description}, 0 to ${wrong.quantity - wrong.returnedQuantity} can come back.`;
        const back = lines.filter((l) => l.quantity > 0);
        if (!back.length) return 'Say how many of something come back.';
        const typed = text(form, 'refundAmount');
        const refundAmount = typed === undefined ? undefined : parseMoney(typed, sale.currency);
        if (refundAmount === null) return `Enter the refund as an amount. ${moneyHint(sale.currency)}.`;
        const reason = text(form, 'reason');
        const result = await api.POST('/v1/orgs/{orgId}/sales/{saleId}/returns', {
          params: { path: { orgId, saleId: sale.id } },
          body: { requestId: request.idFor(), lines: back, ...(refundAmount === undefined ? {} : { refundAmount }), ...(reason ? { reason } : {}) },
        });
        request.settle(result);
        const message = failure(result, 'Could not take this back');
        if (message) return message;
        onDone(result.data!);
      }}
    >
      {!paid && <Notice>This has not been paid, so all of it has to come back together. The sale is then called off and nothing is refunded.</Notice>}
      {open.map((l) => (
        <fieldset key={l.id} className="space-y-2 border-b border-border pb-4">
          <legend className="text-sm font-semibold">{l.description}</legend>
          <Field
            label="How many come back"
            name={`quantity-${l.id}`}
            type="number"
            min={0}
            max={l.quantity - l.returnedQuantity}
            defaultValue={open.length === 1 || !paid ? l.quantity - l.returnedQuantity : 0}
            hint={`${l.quantity - l.returnedQuantity} of ${l.quantity} can come back${paid ? `, for ${formatMoney(l.refundableAmount, sale.currency)}` : ''}`}
          />
          <Checkbox label="Put back in stock" name={`restock-${l.id}`} defaultChecked hint="Clear this when it cannot be sold again" />
        </fieldset>
      ))}
      {paid && sale.amount > 0 && (
        <Field label={`Give back less (${sale.currency}, optional)`} name="refundAmount" inputMode="decimal" hint="Leave empty to give back all that was paid for these" />
      )}
      <Field label="Reason (optional)" name="reason" maxLength={200} />
    </Form>
  );
}
