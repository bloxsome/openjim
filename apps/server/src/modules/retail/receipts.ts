import { eq } from 'drizzle-orm';
import type { Tx } from '../../db/client.js';
import { invoices } from '../../db/schema.js';
import { conflict } from '../../lib/errors.js';
import { formatAmount, formatDay } from '../../lib/format.js';
import { linesOf, refundedSoFar } from '../billing/invoices.js';
import { requireCurrentPerson } from '../billing/person.js';
import type { Messenger } from '../messaging/messenger.js';
import { taxNote } from '../messaging/system-messages.js';
import { requireSale } from './sales.js';

/** Send the receipt of a sale to an address given at the till. Asking again sends it once more only if something was refunded since. */
export async function sendReceipt(tx: Tx, messenger: Messenger, orgId: string, saleId: string, email: string): Promise<string | null> {
  const { invoiceId } = await requireSale(tx, saleId);
  const [invoice] = await tx.select().from(invoices).where(eq(invoices.id, invoiceId));
  if (invoice?.status !== 'paid') throw conflict('There is no receipt until this has been paid');
  if (invoice.personId) await requireCurrentPerson(tx, invoice.personId);
  const { timezone } = await messenger.orgContext(tx, orgId);
  const money = (amount: number) => formatAmount(amount, invoice.currency);
  const refunded = (await refundedSoFar(tx, invoiceId)).amount;
  const items = (await linesOf(tx, invoiceId)).map((l) => {
    const discount = l.discountAmount ? ` (${money(l.discountAmount)} off: ${l.discountReason})` : '';
    return `- ${l.quantity > 1 ? `${l.quantity} × ` : ''}${l.description}: ${money(l.amount)}${discount}`;
  });
  const address = email.trim().toLowerCase();
  const message = await messenger.enqueue(tx, orgId, {
    template: { key: 'retail.receipt' },
    ...(invoice.personId ? { personId: invoice.personId } : {}),
    to: { address },
    key: `retail.receipt:${invoiceId}:${address}:${refunded}`,
    data: {
      invoice: { description: invoice.description, amount: money(invoice.amount), tax: await taxNote(tx, invoice), date: formatDay(invoice.paidAt!, timezone) },
      sale: { items: items.join('\n'), refunded: refunded ? `Refunded: ${money(refunded)}` : '' },
    },
  });
  if (!message) return 'Receipts are switched off under Messages';
  return message.status === 'skipped' ? message.detail : null;
}
