import { ProviderAccessError, UnknownCustomerError, type MethodKind, type PaymentMethod, type PaymentProvider, type ProviderCustomerRef } from '@openjim/provider-kit';
import { and, asc, eq, inArray } from 'drizzle-orm';
import type { Tx } from '../../db/client.js';
import { appointmentBookings, orgs, paymentMethods, people, providerCustomers, subscriptions } from '../../db/schema.js';
import { emit } from '../../events/outbox.js';
import { badRequest, conflict, HttpError, notFound } from '../../lib/errors.js';
import { isUniqueViolation } from '../../lib/pg.js';
import { account, findProvider, orgProvider, providerUnavailable, type BillingDeps } from './provider.js';

export type PaymentMethodRow = typeof paymentMethods.$inferSelect;

const findCustomer = (tx: Tx, personId: string, provider: string) =>
  tx
    .select()
    .from(providerCustomers)
    .where(and(eq(providerCustomers.personId, personId), eq(providerCustomers.provider, provider)));

/** An answer of the provider before anything is written here. Without one, the person is told so. */
async function ask<T>(call: Promise<T>): Promise<T> {
  try {
    return await call;
  } catch (err) {
    if (err instanceof UnknownCustomerError) throw err;
    throw providerUnavailable('The payment provider did not answer, so nothing was saved. Try again in a moment.', err);
  }
}

type Person = typeof people.$inferSelect;

async function loadPerson(tx: Tx, personId: string): Promise<Person> {
  const [person] = await tx.select().from(people).where(eq(people.id, personId));
  if (!person) throw notFound('Person not found');
  return person;
}

const contactOf = (person: Person) => ({ givenName: person.firstName, familyName: person.lastName, ...(person.email ? { email: person.email } : {}) });

/** Do something with a person's customer record at the provider, made now if there is none, or if the account connected today does not know it. */
async function withCustomer<T>(deps: BillingDeps, provider: PaymentProvider, person: Person, act: (customer: ProviderCustomerRef) => Promise<T>): Promise<T> {
  const { orgId, id: personId } = person;
  const [stored] = await deps.db.withOrg(orgId, (tx) => findCustomer(tx, personId, provider.id));
  if (stored) {
    try {
      return await act({ providerCustomerId: stored.providerCustomerId });
    } catch (err) {
      if (!(err instanceof UnknownCustomerError)) throw err;
    }
  }
  const { providerCustomerId } = await ask(provider.createCustomer(account(orgId), { personId, ...contactOf(person) }));
  // Two setups racing each create a customer; the first one stored wins and both use it.
  const [current] = await deps.db.withOrg(orgId, async (tx) => {
    const insert = tx.insert(providerCustomers).values({ orgId, personId, provider: provider.id, providerCustomerId });
    await (stored
      ? insert.onConflictDoUpdate({
          target: [providerCustomers.orgId, providerCustomers.personId, providerCustomers.provider],
          set: { providerCustomerId },
          setWhere: eq(providerCustomers.providerCustomerId, stored.providerCustomerId),
        })
      : insert.onConflictDoNothing());
    return findCustomer(tx, personId, provider.id);
  });
  return act({ providerCustomerId: current!.providerCustomerId });
}

/** Start collecting a payment method in the provider's hosted fields. */
export async function beginMethodSetup(deps: BillingDeps, orgId: string, personId: string, kind: MethodKind, returnUrl?: string) {
  const provider = await orgProvider(deps, orgId);
  if (provider.hostedSetup && !returnUrl) throw badRequest('returnUrl is required: this payment provider hosts its own form');
  if (!(await ask(provider.capabilities(account(orgId)))).methods.includes(kind)) throw badRequest(`${provider.displayName} cannot save this kind of payment method`);
  const person = await deps.db.withOrg(orgId, (tx) => loadPerson(tx, personId));
  const options = { contact: contactOf(person), ...(returnUrl ? { returnUrl } : {}) };
  return withCustomer(deps, provider, person, (customer) => ask(provider.beginMethodSetup(account(orgId), customer, kind, options)));
}

/** What the provider's form left the client with (see AttachMethodBody in the contracts). */
type FormResult = { providerMethodId: string } | { token: string };

/**
 * Turn a form's one-time token into a stored method at the provider. A lost
 * answer is safe to ask for again with the same token.
 */
async function storeToken(provider: PaymentProvider, orgId: string, customer: ProviderCustomerRef, token: string): Promise<PaymentMethod> {
  if (!provider.completeMethodSetup) throw badRequest('This payment provider stores the method itself: send its providerMethodId');
  const result = await ask(provider.completeMethodSetup(account(orgId), customer, token));
  if (result.status === 'failed') {
    throw new HttpError(402, 'payment_method_refused', 'The card was not accepted. Check the details, or use another card.');
  }
  return result.method;
}

/** The methods the provider holds for a person: none for a customer it does not know. */
async function heldMethods(provider: PaymentProvider, orgId: string, customer: ProviderCustomerRef | undefined): Promise<PaymentMethod[]> {
  if (!customer) return [];
  try {
    return await ask(provider.listMethods(account(orgId), { providerCustomerId: customer.providerCustomerId }));
  } catch (err) {
    if (err instanceof UnknownCustomerError) return [];
    throw err;
  }
}

/**
 * Store a method entered in the provider's form. Only its id at the provider
 * and display details are kept, and only if the provider confirms the method
 * belongs to this person's customer record.
 */
export async function attachMethod(deps: BillingDeps, orgId: string, personId: string, entered: FormResult): Promise<PaymentMethodRow> {
  const provider = await orgProvider(deps, orgId);
  const { person, customer } = await deps.db.withOrg(orgId, async (tx) => ({
    person: await loadPerson(tx, personId),
    customer: (await findCustomer(tx, personId, provider.id))[0],
  }));
  let method: PaymentMethod | undefined;
  if ('token' in entered) {
    if (!customer) throw badRequest('Open the card form first');
    method = await withCustomer(deps, provider, person, (ref) => storeToken(provider, orgId, ref, entered.token));
  } else {
    const known = await heldMethods(provider, orgId, customer);
    method = known.find((m) => m.providerMethodId === entered.providerMethodId);
    if (!method) throw badRequest('The payment provider has no such method for this person');
  }
  const { providerMethodId, kind, brand, last4 } = method;

  try {
    return await deps.db.withOrg(orgId, async (tx) => {
      // Serialize attaches for one person so exactly one method ends up the default.
      await tx.select({ id: people.id }).from(people).where(eq(people.id, personId)).for('update');
      const existing = await tx.select().from(paymentMethods).where(eq(paymentMethods.personId, personId));
      // A token sent again is a repeat of a request whose answer was lost.
      const stored = 'token' in entered && existing.find((m) => m.provider === provider.id && m.providerMethodId === providerMethodId);
      if (stored) return stored;
      const [row] = await tx
        .insert(paymentMethods)
        .values({
          orgId,
          personId,
          provider: provider.id,
          providerMethodId,
          kind,
          brand: brand ?? null,
          last4: last4 ?? null,
          isDefault: existing.length === 0,
        })
        .returning();
      await emit(tx, orgId, 'payment_method.added', { personId, paymentMethodId: row!.id });
      return row!;
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw conflict('This payment method is already saved');
    throw err;
  }
}

/**
 * Store every method the provider holds for this person that is not stored
 * yet. Used after a provider-hosted form, where the client never learns the
 * new method's id. Returns the person's methods afterwards.
 */
export async function syncMethods(deps: BillingDeps, orgId: string, personId: string): Promise<PaymentMethodRow[]> {
  const provider = await orgProvider(deps, orgId);
  const [customer] = await deps.db.withOrg(orgId, async (tx) => {
    await loadPerson(tx, personId);
    return findCustomer(tx, personId, provider.id);
  });
  // Only a hosted form saves methods behind the client's back; other providers attach them one by one.
  const held = provider.hostedSetup ? await heldMethods(provider, orgId, customer) : [];

  return deps.db.withOrg(orgId, async (tx) => {
    // Same lock as attachMethod, so exactly one method ends up the default.
    await tx.select({ id: people.id }).from(people).where(eq(people.id, personId)).for('update');
    const stored = await tx.select().from(paymentMethods).where(eq(paymentMethods.personId, personId));
    const known = new Set(stored.filter((m) => m.provider === provider.id).map((m) => m.providerMethodId));
    let count = stored.length;
    for (const method of held) {
      if (known.has(method.providerMethodId)) continue;
      const [row] = await tx
        .insert(paymentMethods)
        .values({
          orgId,
          personId,
          provider: provider.id,
          providerMethodId: method.providerMethodId,
          kind: method.kind,
          brand: method.brand ?? null,
          last4: method.last4 ?? null,
          isDefault: count === 0,
        })
        .returning();
      count += 1;
      await emit(tx, orgId, 'payment_method.added', { personId, paymentMethodId: row!.id });
    }
    return tx.select().from(paymentMethods).where(eq(paymentMethods.personId, personId)).orderBy(asc(paymentMethods.createdAt));
  });
}

/** The method, locked, if nothing depends on it any more; otherwise the reason it has to stay. */
async function removable(tx: Tx, personId: string, methodId: string): Promise<PaymentMethodRow> {
  const [method] = await tx
    .select()
    .from(paymentMethods)
    .where(and(eq(paymentMethods.id, methodId), eq(paymentMethods.personId, personId)))
    .for('update');
  if (!method) throw notFound('Payment method not found');
  const [billed] = await tx
    .select({ id: subscriptions.id })
    .from(subscriptions)
    .where(and(eq(subscriptions.paymentMethodId, method.id), inArray(subscriptions.status, ['active', 'past_due'])));
  if (billed) throw conflict('A membership is still billed to this payment method');
  const [paying] = await tx
    .select({ id: appointmentBookings.id })
    .from(appointmentBookings)
    .where(and(eq(appointmentBookings.paymentMethodId, method.id), eq(appointmentBookings.awaitingPayment, true)));
  if (paying) throw conflict('A payment for an appointment is still being confirmed with this payment method. Try again in a few minutes');
  return method;
}

/** Whether a call failed because the provider refuses the gym's keys, or there are none. Trying again does not help. */
export const isAccessRefusal = (err: unknown): boolean => err instanceof ProviderAccessError || (err instanceof HttpError && err.cause instanceof ProviderAccessError);

/**
 * Fail if the connected provider does not answer about this person, before something begins that needs it later. Refused
 * keys are an answer.
 */
export async function assertProviderAnswers(deps: BillingDeps, orgId: string, personId: string): Promise<void> {
  const { provider, customer } = await deps.db.withOrg(orgId, async (tx) => {
    const id = (await tx.select({ provider: orgs.paymentProvider }).from(orgs))[0]!.provider;
    return { provider: id ? findProvider(deps.payments, id) : undefined, customer: id ? (await findCustomer(tx, personId, id))[0] : undefined };
  });
  if (!provider || !customer) return;
  try {
    await provider.listMethods(account(orgId), { providerCustomerId: customer.providerCustomerId });
  } catch (err) {
    if (err instanceof UnknownCustomerError || isAccessRefusal(err)) return;
    throw providerUnavailable('The payment provider did not answer, so nothing was changed. Try again in a moment.', err);
  }
}

/**
 * Remove a stored method at the provider and here. Refused while a live
 * membership bills to it. The provider comes first: a method forgotten only
 * here would stay chargeable there, and a hosted form would bring it back.
 *
 * With `leftThere` it is also removed when the provider refuses the gym's keys. That is called in the transaction that
 * removes the method here, whenever the provider did not let go of it.
 */
export async function removeMethod(
  deps: BillingDeps, orgId: string, personId: string, methodId: string, leftThere?: (tx: Tx, method: PaymentMethodRow) => Promise<void>,
): Promise<void> {
  const { method, current } = await deps.db.withOrg(orgId, async (tx) => ({
    method: await removable(tx, personId, methodId),
    current: (await tx.select({ provider: orgs.paymentProvider }).from(orgs))[0]!.provider,
  }));
  const provider = findProvider(deps.payments, method.provider);
  let released = false;
  try {
    await provider?.detachMethod(account(orgId), method.providerMethodId);
    released = provider !== undefined;
  } catch (err) {
    // The keys of a provider the gym has left may not work any more, which must not keep the card here for good.
    if (current === method.provider && !(leftThere && isAccessRefusal(err))) throw providerUnavailable('The payment provider did not answer, so nothing was removed. Try again in a moment.', err);
  }
  await deps.db.withOrg(orgId, async (tx) => {
    const [gone] = await tx.select().from(paymentMethods).where(eq(paymentMethods.id, methodId)).for('update');
    // The same request sent twice at once.
    if (!gone) return;
    // Whatever chose this method since it was checked is left without one, as the provider has let go of it.
    await tx.update(subscriptions).set({ paymentMethodId: null }).where(eq(subscriptions.paymentMethodId, gone.id));
    await tx.delete(paymentMethods).where(eq(paymentMethods.id, gone.id));
    if (!released) await leftThere?.(tx, gone);
    if (!gone.isDefault) return;
    const [next] = await tx
      .select({ id: paymentMethods.id })
      .from(paymentMethods)
      .where(eq(paymentMethods.personId, personId))
      .orderBy(asc(paymentMethods.createdAt))
      .limit(1);
    if (next) await tx.update(paymentMethods).set({ isDefault: true }).where(eq(paymentMethods.id, next.id));
  });
}
