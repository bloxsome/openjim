import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { registerOwner, startHarness, unique, type Harness } from './test/harness.js';

/**
 * One member's path through every phase 1 module using only the public API:
 * the modules are tested separately, this proves they fit together.
 */
let h: Harness;
beforeAll(async () => {
  h = await startHarness();
});
afterAll(() => h.close());

it('a member joins, signs the waiver, buys a pack, books, checks in and is charged a credit', async () => {
  const owner = await registerOwner(h, 'Journey Gym');
  const staff = (method: string, path: string, payload?: object) =>
    h.app.inject({ method: method as 'GET', url: `/v1/orgs/${owner.orgId}${path}`, headers: owner.headers, ...(payload ? { payload } : {}) });

  // The gym sets itself up.
  expect((await staff('PUT', '/payment-provider', { provider: 'fake' })).statusCode).toBe(200);
  const location = (await staff('POST', '/locations', { name: 'Main', timezone: 'America/New_York' })).json();
  const waiver = (await staff('POST', '/documents', { name: 'Liability waiver', body: 'I accept the risks.' })).json();
  const pack = (await staff('POST', '/plans', { name: '2-class pack', kind: 'pack', priceAmount: 3000, classCredits: 2 })).json();
  const startsAt = new Date(Date.now() + 10 * 60_000);
  const session = (
    await staff('POST', '/class-sessions', { locationId: location.id, name: 'Barbell club', startsAt: startsAt.toISOString(), durationMinutes: 60, capacity: 8 })
  ).json();
  expect(session.id).toBeTruthy();

  // A member signs up from the gym's public link.
  const email = `journey-${unique()}@example.com`;
  const joined = await h.app.inject({
    method: 'POST',
    url: `/v1/public/orgs/${owner.slug}/join`,
    payload: { email, password: 'a long member password', firstName: 'Jo', lastName: 'Journey' },
  });
  expect(joined.statusCode).toBe(201);
  const headers = { authorization: `Bearer ${joined.json().token}` };
  const my = (method: string, path: string, payload?: object) =>
    h.app.inject({ method: method as 'GET', url: `/v1/my/orgs/${owner.orgId}${path}`, headers, ...(payload ? { payload } : {}) });

  // Without a waiver or a membership they cannot book.
  const tooEarly = await my('POST', '/reservations', { sessionId: session.id });
  expect(tooEarly.json().error.code).toBe('waiver_required');

  expect((await my('POST', `/documents/${waiver.id}/sign`, { signedName: 'Jo Journey', version: waiver.version })).statusCode).toBe(201);
  expect((await my('POST', '/reservations', { sessionId: session.id })).json().error.code).toBe('no_membership');

  // They save a card and buy the pack.
  const setup = await my('POST', '/payment-methods/setup', { kind: 'card' });
  expect(setup.statusCode).toBe(200);
  // Stands in for the provider's own card form, which runs on the member's device.
  h.fake.attachMethod({ providerCustomerId: setup.json().data.customerId }, 'pm_fake_ok');
  const method = await my('POST', '/payment-methods', { providerMethodId: 'pm_fake_ok' });
  expect(method.statusCode).toBe(201);
  const bought = await my('POST', '/subscriptions', { requestId: randomUUID(), planId: pack.id, payment: { type: 'method', paymentMethodId: method.json().id } });
  expect(bought.statusCode).toBe(201);
  expect(bought.json()).toMatchObject({ subscription: { status: 'active', creditsRemaining: 2 }, invoice: { status: 'paid', amount: 3000 } });

  // Now they can book, which holds one credit, and check themselves in.
  const booking = await my('POST', '/reservations', { sessionId: session.id });
  expect(booking.statusCode).toBe(201);
  expect(booking.json().status).toBe('booked');
  expect((await my('GET', '/subscriptions')).json()[0].creditsRemaining).toBe(1);
  expect([200, 201]).toContain((await my('POST', '/checkins', { sessionId: session.id })).statusCode);

  // Staff see the whole picture.
  const roster = (await staff('GET', `/class-sessions/${session.id}/roster`)).json();
  expect(roster).toHaveLength(1);
  expect(roster[0]).toMatchObject({ status: 'booked', checkedIn: true, person: { firstName: 'Jo' } });
  const person = (await staff('GET', `/people?q=${encodeURIComponent(email)}`)).json()[0];
  expect(person).toMatchObject({ status: 'active', hasAccount: true });

  const types = (await h.db.pool.query('select type from outbox_events where org_id = $1', [owner.orgId])).rows.map((r) => r.type);
  for (const type of ['person.created', 'document.signed', 'payment_method.added', 'subscription.started', 'invoice.paid', 'reservation.booked', 'checkin.created']) {
    expect(types).toContain(type);
  }
});
