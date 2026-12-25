import { createHmac, timingSafeEqual } from 'node:crypto';
import { WebhookVerificationError, type PaymentEvent, type RawWebhookRequest } from '@openjim/provider-kit';
import type { SquareCard, SquareMoney, SquarePayment, SquareRefund } from './client.js';
import { mapDecline } from './declines.js';
import { toMethod, toMoney } from './mapping.js';

const SIGNATURE_HEADER = 'x-square-hmacsha256-signature';

/** Square signs the address it was given followed by the body: base64 of HMAC-SHA256 with the subscription's signature key. */
export const signatureOf = (url: string, body: Buffer | string, key: string): string => createHmac('sha256', key).update(url).update(body).digest('base64');

export function verifySignature(request: RawWebhookRequest, key: string): void {
  if (!request.url) throw new WebhookVerificationError('Square signs the webhook address, and it is not known');
  const name = Object.keys(request.headers).find((header) => header.toLowerCase() === SIGNATURE_HEADER);
  const given = name ? request.headers[name] : undefined;
  if (typeof given !== 'string') throw new WebhookVerificationError(`Missing ${SIGNATURE_HEADER} header`);
  const [a, b] = [Buffer.from(given), Buffer.from(signatureOf(request.url, request.rawBody, key))];
  if (a.length !== b.length || !timingSafeEqual(a, b)) throw new WebhookVerificationError();
}

interface SquareDispute {
  id?: string;
  state?: string;
  due_at?: string | null;
  amount_money?: SquareMoney;
  disputed_payment?: { payment_id?: string | null };
}

export interface SquareEvent {
  type?: string;
  data?: { id?: string; object?: { payment?: SquarePayment; refund?: SquareRefund; card?: SquareCard; dispute?: SquareDispute } };
}

/**
 * Square's signature carries no time, so an old delivery cannot be told from a
 * new one, and Square does not promise an order. Neither matters here: every
 * event carries the whole object, only final states are reported, and a final
 * state never changes back.
 */
export function translateEvent(event: SquareEvent): PaymentEvent[] {
  const { id, object = {} } = event.data ?? {};
  switch (event.type) {
    case 'payment.created':
    case 'payment.updated':
      return paymentOutcome(object.payment);
    case 'refund.created':
    case 'refund.updated':
      return refundOutcome(object.refund);
    case 'dispute.created':
      return disputeOpened(object.dispute);
    case 'dispute.state.updated':
      return disputeClosed(object.dispute);
    case 'card.updated':
    case 'card.automatically_updated': {
      const method = object.card && toMethod(object.card);
      return method ? [{ type: 'method.updated', providerMethodId: method.providerMethodId, method }] : [];
    }
    case 'card.disabled': {
      const cardId = object.card?.id ?? id;
      return cardId ? [{ type: 'method.removed', providerMethodId: cardId }] : [];
    }
    default:
      return [];
  }
}

function paymentOutcome(payment: SquarePayment | undefined): PaymentEvent[] {
  if (!payment?.id) return [];
  const metadata: Record<string, string> = payment.reference_id ? { paymentId: payment.reference_id } : {};
  const about = { providerPaymentId: payment.id, metadata };
  if (payment.status === 'COMPLETED' && payment.amount_money) return [{ type: 'payment.succeeded', ...about, amount: toMoney(payment.amount_money) }];
  if (payment.status === 'FAILED' || payment.status === 'CANCELED') {
    return [{ type: 'payment.failed', ...about, ...(mapDecline(payment.card_details?.errors ?? []) ?? { reason: 'unknown', retryable: false }) }];
  }
  return [];
}

function refundOutcome(refund: SquareRefund | undefined): PaymentEvent[] {
  const status = refund?.status === 'COMPLETED' ? 'succeeded' : refund?.status === 'FAILED' || refund?.status === 'REJECTED' ? 'failed' : undefined;
  // A refund without a payment was made by hand in Square and belongs to nothing here.
  if (!status || !refund?.id || !refund.payment_id || !refund.amount_money) return [];
  return [{ type: 'refund.updated', providerRefundId: refund.id, providerPaymentId: refund.payment_id, status, amount: toMoney(refund.amount_money) }];
}

function disputeOpened(dispute: SquareDispute | undefined): PaymentEvent[] {
  const providerPaymentId = dispute?.disputed_payment?.payment_id;
  if (!dispute?.id || !providerPaymentId || !dispute.amount_money) return [];
  const respondBy = dispute.due_at ? { respondBy: dispute.due_at } : {};
  return [{ type: 'dispute.opened', providerDisputeId: dispute.id, providerPaymentId, amount: toMoney(dispute.amount_money), ...respondBy }];
}

function disputeClosed(dispute: SquareDispute | undefined): PaymentEvent[] {
  // ACCEPTED: the gym gave the money back without a fight.
  const outcome = dispute?.state === 'WON' ? 'won' : dispute?.state === 'LOST' || dispute?.state === 'ACCEPTED' ? 'lost' : undefined;
  return dispute?.id && outcome ? [{ type: 'dispute.closed', providerDisputeId: dispute.id, outcome }] : [];
}
