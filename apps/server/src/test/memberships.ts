import { randomUUID } from 'node:crypto';
import { FAKE_METHODS } from '@openjim/provider-kit';
import type { LightMyRequestResponse } from 'fastify';
import { expect } from 'vitest';
import { purchase } from '../modules/billing/purchasing.js';
import { coachingKit } from './coaching.js';
import { addMemberWithAccount, registerOwner, type Actor, type Harness } from './harness.js';

type Json = Record<string, any>;

/** Gyms that sell memberships, for tests about what happens to one later. Times in the past keep one test's jobs away from another's members. */
export function membershipKit(h: Harness) {
  const kit = coachingKit(h);
  const deps = { db: h.db, payments: h.payments };
  const rows = async (sql: string, ...params: unknown[]): Promise<Json[]> => (await h.db.pool.query(sql, params)).rows;
  const my = (who: Actor, method: 'GET' | 'POST' | 'DELETE', path: string, payload?: object): Promise<LightMyRequestResponse> =>
    h.app.inject({ method, url: `/v1/my/orgs/${who.orgId}${path}`, headers: who.headers, ...(payload ? { payload } : {}) });

  async function gym(timezone = 'America/New_York', settings: object = {}) {
    const owner = await registerOwner(h);
    await h.db.pool.query("update orgs set payment_provider = 'fake' where id = $1", [owner.orgId]);
    const locationId = await kit.addLocation(owner, timezone);
    if (Object.keys(settings).length) await kit.ok(owner, 'PATCH', '/billing-settings', settings);

    const plan = async (fields: object = {}): Promise<Json> => kit.ok(owner, 'POST', '/plans', { name: 'Unlimited', kind: 'recurring', priceAmount: 15000, intervalUnit: 'month', ...fields });
    const taxRate = async (percentage: number, inclusive = false): Promise<string> => (await kit.ok(owner, 'POST', '/tax-rates', { name: `Tax ${percentage}`, percentage, inclusive })).id;

    async function member(method: string | null = FAKE_METHODS.ok) {
      const person = await addMemberWithAccount(h, owner.orgId);
      const card = async (providerMethodId: string): Promise<string> => {
        const setup = await my(person, 'POST', '/payment-methods/setup', {});
        h.fake.attachMethod({ providerCustomerId: setup.json().data.customerId }, providerMethodId);
        return (await my(person, 'POST', '/payment-methods', { providerMethodId })).json().id;
      };
      return { ...person, card, methodId: method && (await card(method)) };
    }
    type Member = Awaited<ReturnType<typeof member>>;

    const payWith = (who: Member) => (who.methodId ? ({ type: 'method', paymentMethodId: who.methodId } as const) : ({ type: 'manual' } as const));
    /** Sell a membership as if the clock read `now`. */
    async function sold(who: Member, planId: string, now: string, startsOn?: string): Promise<string> {
      const { subscriptionId } = await purchase(deps, { orgId: owner.orgId, personId: who.personId, planId, payment: payWith(who), requestId: randomUUID(), startsOn, now: new Date(now) });
      return subscriptionId;
    }
    /** Sell one now, through the API. */
    const sell = async (who: Member, planId: string, extra: object = {}): Promise<Json> =>
      (await kit.ok(owner, 'POST', `/people/${who.personId}/subscriptions`, { requestId: randomUUID(), planId, payment: payWith(who), ...extra })).subscription;

    return { owner, locationId, plan, taxRate, member, payWith, sold, sell };
  }

  const sub = async (id: string): Promise<Json> => (await rows('select * from subscriptions where id = $1', id))[0]!;
  /** Its invoices, the earliest period first: amount, tax and status. */
  const bills = async (id: string) => (await rows('select amount, tax_amount, status from invoices where subscription_id = $1 order by period_start', id)).map((i) => [i.amount, i.tax_amount, i.status]);
  const periodEnd = async (id: string): Promise<string> => (await sub(id)).current_period_end.toISOString();
  const eventsOf = async (orgId: string, prefix: string): Promise<string[]> =>
    (await rows('select type from outbox_events where org_id = $1 and starts_with(type, $2) order by occurred_at, id', orgId, prefix)).map((r) => r.type);
  const refusal = async (reply: Promise<LightMyRequestResponse>): Promise<[number, string]> => {
    const res = await reply;
    return [res.statusCode, res.json().error?.code];
  };
  /** Subjects of the emails sent to a member. */
  async function mail(orgId: string, address: string): Promise<string[]> {
    await h.processEvents(orgId);
    await h.deliverMessages(orgId);
    return h.email.sent.filter((m) => m.input.to.address === address).map((m) => m.input.subject);
  }
  const expectOk = async (reply: Promise<LightMyRequestResponse>): Promise<Json> => {
    const res = await reply;
    expect(res.statusCode, res.body).toBeLessThan(300);
    return res.json();
  };
  return { ...kit, deps, rows, my, gym, sub, bills, periodEnd, eventsOf, refusal, mail, expectOk };
}
