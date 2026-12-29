import type Stripe from 'stripe';
import type { PaymentEvent } from '@openjim/provider-kit';
import { mapDecline } from './declines.js';
import { idOf, toPaymentMethod } from './mapping.js';
import { fromStripe } from './units.js';

export function translateEvent(event: Stripe.Event): PaymentEvent[] {
  switch (event.type) {
    case 'payment_intent.succeeded': {
      const intent = event.data.object;
      return [
        {
          type: 'payment.succeeded',
          providerPaymentId: intent.id,
          amount: fromStripe(intent.amount_received || intent.amount, intent.currency),
          metadata: { ...intent.metadata },
        },
      ];
    }
    case 'payment_intent.payment_failed': {
      const intent = event.data.object;
      return [{ type: 'payment.failed', providerPaymentId: intent.id, ...mapDecline(intent.last_payment_error), metadata: { ...intent.metadata } }];
    }
    // `charge.refund.updated` describes the same refunds and is left out on
    // purpose, so one change is not reported twice.
    case 'refund.created':
    case 'refund.updated':
    case 'refund.failed': {
      const refund = event.data.object;
      const providerPaymentId = idOf(refund.payment_intent);
      // A canceled refund gives nothing back, like a failed one. Pending and
      // requires_action are not outcomes; a refund of a charge that has no
      // PaymentIntent was not made through OpenJim.
      const status = refund.status === 'succeeded' ? 'succeeded' : refund.status === 'failed' || refund.status === 'canceled' ? 'failed' : undefined;
      if (!providerPaymentId || !status) return [];
      return [{ type: 'refund.updated', providerRefundId: refund.id, providerPaymentId, status, amount: fromStripe(refund.amount, refund.currency) }];
    }
    case 'charge.dispute.created': {
      const dispute = event.data.object;
      const providerPaymentId = idOf(dispute.payment_intent);
      if (!providerPaymentId) return [];
      const opened: PaymentEvent = { type: 'dispute.opened', providerDisputeId: dispute.id, providerPaymentId, amount: fromStripe(dispute.amount, dispute.currency) };
      // Stripe sends 0 when the bank does not accept a response.
      const dueBy = dispute.evidence_details?.due_by;
      if (dueBy) opened.respondBy = new Date(dueBy * 1000).toISOString();
      return [opened];
    }
    case 'charge.dispute.closed': {
      const dispute = event.data.object;
      // warning_closed, prevented and the like did not move money either way.
      const outcome = dispute.status === 'won' ? 'won' : dispute.status === 'lost' ? 'lost' : undefined;
      return outcome ? [{ type: 'dispute.closed', providerDisputeId: dispute.id, outcome }] : [];
    }
    // The second is Stripe's card updater replacing an expired or reissued card.
    case 'payment_method.updated':
    case 'payment_method.automatically_updated': {
      const method = toPaymentMethod(event.data.object);
      return method ? [{ type: 'method.updated', providerMethodId: method.providerMethodId, method }] : [];
    }
    case 'payment_method.detached':
      return [{ type: 'method.removed', providerMethodId: event.data.object.id }];
    default:
      return [];
  }
}
