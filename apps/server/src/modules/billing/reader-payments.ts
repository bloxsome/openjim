import { ReaderUnavailableError, UnknownCustomerError, UnsupportedCapabilityError, type ChargeResult, type InPersonState, type PaymentProvider } from '@openjim/provider-kit';
import { and, eq, isNull } from 'drizzle-orm';
import type { Tx } from '../../db/client.js';
import { cardReaders, invoices, payments, providerCustomers } from '../../db/schema.js';
import { conflict, notFound } from '../../lib/errors.js';
import { applyPaymentOutcome } from './charging.js';
import type { InvoiceRow, PaymentRow } from './invoices.js';
import { account, findProvider, providerUnavailable, type BillingDeps } from './provider.js';

/**
 * Taking a card on a reader. It is written down first, like every charge, and
 * then takes two calls: the provider makes the payment, which nobody can see
 * yet, and only once its id is stored here is a reader told to ask for a card.
 * So a payment that somebody could have paid can always be looked up.
 */

/** Write down that an open invoice is to be paid on a reader. */
export async function startReaderPayment(tx: Tx, invoice: InvoiceRow, readerId: string): Promise<string> {
  const [reader] = await tx.select().from(cardReaders).where(eq(cardReaders.id, readerId));
  if (!reader) throw notFound('Card reader not found');
  const attempt = invoice.attemptCount + 1;
  await tx.update(invoices).set({ attemptCount: attempt }).where(eq(invoices.id, invoice.id));
  const [payment] = await tx
    .insert(payments)
    .values({
      orgId: invoice.orgId,
      invoiceId: invoice.id,
      provider: reader.provider,
      status: 'pending',
      amount: invoice.amount,
      currency: invoice.currency,
      idempotencyKey: `inv_${invoice.id}_a${attempt}`,
      offSession: false,
      tender: 'reader',
      providerReaderId: reader.providerReaderId,
    })
    .returning({ id: payments.id });
  return payment!.id;
}

/** A provider that can drive card readers. */
export type ReaderProvider = PaymentProvider &
  Required<Pick<PaymentProvider, 'listReaders' | 'registerReader' | 'beginInPersonPayment' | 'presentOnReader' | 'readerPaymentState' | 'cancelReaderPayment'>>;

export async function readerProvider(deps: Pick<BillingDeps, 'payments'>, orgId: string, id: string | null | undefined): Promise<ReaderProvider | undefined> {
  const provider = id ? findProvider(deps.payments, id) : undefined;
  return provider && (await provider.capabilities(account(orgId))).inPerson.includes('reader') ? (provider as ReaderProvider) : undefined;
}

const load = (deps: BillingDeps, orgId: string, paymentId: string): Promise<PaymentRow | undefined> =>
  deps.db.withOrg(orgId, async (tx) => (await tx.select().from(payments).where(eq(payments.id, paymentId)))[0]);

const canceled: ChargeResult = { status: 'failed', reason: 'canceled', retryable: false };

/** Ask for the card. Throws when it is certain that nobody was asked, after recording that the payment failed. */
export async function presentReaderPayment(deps: BillingDeps, orgId: string, paymentId: string, now: Date): Promise<void> {
  const payment = await load(deps, orgId, paymentId);
  if (payment?.status !== 'pending' || payment.providerPaymentId || !payment.providerReaderId) return;
  const callOff = () => deps.db.withOrg(orgId, (tx) => applyPaymentOutcome(tx, paymentId, canceled, now, 'charge'));
  const provider = await readerProvider(deps, orgId, payment.provider);
  if (!provider) {
    await callOff();
    throw conflict('This payment provider cannot take a card in person');
  }

  let providerPaymentId: string;
  try {
    const [customer] = await deps.db.withOrg(orgId, (tx) =>
      tx
        .select({ providerCustomerId: providerCustomers.providerCustomerId })
        .from(providerCustomers)
        .innerJoin(invoices, eq(invoices.personId, providerCustomers.personId))
        .where(and(eq(invoices.id, payment.invoiceId), eq(providerCustomers.provider, provider.id))),
    );
    const input = {
      kind: 'reader',
      amount: { amount: payment.amount, currency: payment.currency },
      saveMethod: false,
      metadata: { orgId, invoiceId: payment.invoiceId, paymentId },
    } as const;
    ({ providerPaymentId } = await provider
      .beginInPersonPayment(account(orgId), { ...input, idempotencyKey: payment.idempotencyKey, ...(customer ? { customer } : {}) })
      .catch((err: unknown) => {
        if (!(err instanceof UnknownCustomerError)) throw err;
        // The card at the reader pays all the same. Other details need another key.
        return provider.beginInPersonPayment(account(orgId), { ...input, idempotencyKey: `${payment.idempotencyKey}_anyone` });
      }));
  } catch (err) {
    await callOff();
    if (err instanceof UnsupportedCapabilityError) throw conflict(`${provider.displayName} cannot take ${payment.currency} on a card reader. Take the payment another way.`);
    throw providerUnavailable('The payment provider did not answer, so no card was asked for. Try again, or take the payment another way.', err);
  }

  const stored = await deps.db.withOrg(orgId, (tx) =>
    tx
      .update(payments)
      .set({ providerPaymentId })
      .where(and(eq(payments.id, paymentId), eq(payments.status, 'pending'), isNull(payments.providerPaymentId)))
      .returning({ id: payments.id }),
  );
  // The same request sent twice at once: the other one is showing it.
  if (!stored.length) return;
  try {
    await provider.presentOnReader(account(orgId), { providerPaymentId, providerReaderId: payment.providerReaderId });
  } catch (err) {
    // Without a clear refusal the reader may be asking for the card right now. Its state tells, and it can be canceled.
    if (!(err instanceof ReaderUnavailableError)) return;
    await followReaderPayment(deps, orgId, paymentId, 'cancel', now);
    throw conflict(err.message);
  }
}

/** Ask the provider how a payment on a reader is going, or cancel it, and record the outcome if there is one. */
export async function followReaderPayment(deps: BillingDeps, orgId: string, paymentId: string, what: 'look' | 'cancel', now: Date): Promise<void> {
  const payment = await load(deps, orgId, paymentId);
  if (payment?.status !== 'pending' || !payment.providerPaymentId || !payment.providerReaderId) return;
  const provider = await readerProvider(deps, orgId, payment.provider);
  if (!provider) throw conflict(`Payment provider "${payment.provider}" is not installed on this server`);
  const ref = { providerPaymentId: payment.providerPaymentId, providerReaderId: payment.providerReaderId };
  let state: InPersonState;
  try {
    state = await (what === 'cancel' ? provider.cancelReaderPayment(account(orgId), ref) : provider.readerPaymentState(account(orgId), ref));
  } catch (err) {
    throw providerUnavailable('The payment provider did not answer. The payment may still be on the card reader.', err);
  }
  if (state.status !== 'waiting') await deps.db.withOrg(orgId, (tx) => applyPaymentOutcome(tx, paymentId, state, now, 'webhook'));
}
