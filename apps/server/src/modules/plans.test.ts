import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addMemberWithAccount, addStaff, registerOwner, startHarness, unique, type Actor, type Harness } from '../test/harness.js';

let h: Harness;

beforeAll(async () => {
  h = await startHarness();
});

afterAll(async () => {
  await h.close();
});

const monthly = { name: 'Unlimited', kind: 'recurring', priceAmount: 15000, intervalUnit: 'month' };

function createPlan(actor: Actor, payload: object) {
  return h.app.inject({ method: 'POST', url: `/v1/orgs/${actor.orgId}/plans`, headers: actor.headers, payload });
}

async function eventTypes(orgId: string): Promise<string[]> {
  const res = await h.db.pool.query('select type from outbox_events where org_id = $1', [orgId]);
  return res.rows.map((r) => r.type as string);
}

describe('plans', () => {
  it('creates recurring plans with defaults and packs with their own fields', async () => {
    const owner = await registerOwner(h);

    const res = await createPlan(owner, monthly);
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({
      orgId: owner.orgId,
      name: 'Unlimited',
      description: null,
      kind: 'recurring',
      priceAmount: 15000,
      currency: 'USD',
      intervalUnit: 'month',
      intervalCount: 1,
      classCredits: null,
      expiresAfterDays: null,
      active: true,
    });

    const limited = await createPlan(owner, { ...monthly, name: '8 a month', intervalCount: 3, classCredits: 8, currency: 'cad', expiresAfterDays: 30 });
    expect(limited.json()).toMatchObject({ intervalCount: 3, classCredits: 8, currency: 'CAD', expiresAfterDays: null });

    const pack = await createPlan(owner, { name: '10 pack', kind: 'pack', priceAmount: 18000, classCredits: 10, expiresAfterDays: 90, intervalUnit: 'month' });
    expect(pack.statusCode).toBe(201);
    expect(pack.json()).toMatchObject({ kind: 'pack', classCredits: 10, expiresAfterDays: 90, intervalUnit: null, intervalCount: null });

    const list = await h.app.inject({ url: `/v1/orgs/${owner.orgId}/plans`, headers: owner.headers });
    expect(list.json().map((p: { name: string }) => p.name)).toEqual(['10 pack', '8 a month', 'Unlimited']);
    expect((await eventTypes(owner.orgId)).filter((t) => t === 'plan.created')).toHaveLength(3);
  });

  it("defaults the currency to the organization's", async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: '/v1/auth/register',
      payload: { email: `owner-${unique()}@example.com`, password: 'correct horse battery', name: 'Eva', orgName: 'Eisenwerk', defaultCurrency: 'EUR' },
    });
    const orgId = res.json().memberships[0].org.id as string;
    const plan = await h.app.inject({
      method: 'POST',
      url: `/v1/orgs/${orgId}/plans`,
      headers: { authorization: `Bearer ${res.json().token}` },
      payload: monthly,
    });
    expect(plan.json().currency).toBe('EUR');
  });

  it('validates input', async () => {
    const owner = await registerOwner(h);
    const bad = [
      { name: 'No interval', kind: 'recurring', priceAmount: 1000 },
      { name: 'No credits', kind: 'pack', priceAmount: 1000 },
      { name: 'No credits', kind: 'drop_in', priceAmount: 1000, classCredits: null },
      { ...monthly, priceAmount: -1 },
      { ...monthly, priceAmount: 10.5 },
      { ...monthly, intervalCount: 0 },
      { ...monthly, intervalUnit: 'day' },
      { ...monthly, name: '' },
      { ...monthly, currency: 'DOLLARS' },
    ];
    for (const payload of bad) {
      const res = await createPlan(owner, payload);
      expect(res.statusCode, JSON.stringify(payload)).toBe(400);
      expect(res.json().error.code).toBe('validation_failed');
    }
  });

  it('lets any staff member read plans but only plan managers change them', async () => {
    const owner = await registerOwner(h);
    const coach = await addStaff(h, owner, 'Coach');
    const admin = await addStaff(h, owner, 'Admin');
    const outsider = await registerOwner(h, 'Other Gym');
    const plan = (await createPlan(admin, monthly)).json();
    const url = `/v1/orgs/${owner.orgId}/plans`;

    expect((await h.app.inject({ url, headers: coach.headers })).statusCode).toBe(200);
    expect((await createPlan(coach, monthly)).statusCode).toBe(403);
    expect((await h.app.inject({ method: 'PATCH', url: `${url}/${plan.id}`, headers: coach.headers, payload: { name: 'X' } })).statusCode).toBe(403);
    expect((await h.app.inject({ url })).statusCode).toBe(401);

    // Another organization can neither see nor change it.
    expect((await h.app.inject({ url, headers: outsider.headers })).statusCode).toBe(404);
    const foreign = await h.app.inject({
      method: 'PATCH',
      url: `/v1/orgs/${outsider.orgId}/plans/${plan.id}`,
      headers: outsider.headers,
      payload: { name: 'Hijacked' },
    });
    expect(foreign.statusCode).toBe(404);
    expect((await h.app.inject({ url, headers: owner.headers })).json()[0].name).toBe('Unlimited');
  });

  it('updates a plan without touching what existing subscribers pay', async () => {
    const owner = await registerOwner(h);
    const member = await addMemberWithAccount(h, owner.orgId);
    const plan = (await createPlan(owner, { ...monthly, classCredits: 8 })).json();
    const sold = await h.app.inject({
      method: 'POST',
      url: `/v1/orgs/${owner.orgId}/people/${member.personId}/subscriptions`,
      headers: owner.headers,
      payload: { requestId: randomUUID(), planId: plan.id, payment: { type: 'manual' } },
    });
    expect(sold.statusCode).toBe(201);

    const url = `/v1/orgs/${owner.orgId}/plans/${plan.id}`;
    const res = await h.app.inject({
      method: 'PATCH',
      url,
      headers: owner.headers,
      payload: { name: 'Unlimited+', description: 'Everything', priceAmount: 17500, classCredits: null },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ name: 'Unlimited+', description: 'Everything', priceAmount: 17500, classCredits: null, intervalUnit: 'month' });
    expect(await eventTypes(owner.orgId)).toContain('plan.updated');

    const [subscription] = (await h.app.inject({ url: `/v1/my/orgs/${owner.orgId}/subscriptions`, headers: member.headers })).json();
    expect(subscription).toMatchObject({ priceAmount: 15000, creditsRemaining: 8, planName: 'Unlimited+' });

    // An omitted field is left alone; null clears the description.
    const cleared = await h.app.inject({ method: 'PATCH', url, headers: owner.headers, payload: { description: null } });
    expect(cleared.json()).toMatchObject({ name: 'Unlimited+', description: null, priceAmount: 17500 });
    expect((await h.app.inject({ method: 'PATCH', url, headers: owner.headers, payload: { priceAmount: -5 } })).statusCode).toBe(400);
    const missing = `/v1/orgs/${owner.orgId}/plans/${owner.orgId}`;
    expect((await h.app.inject({ method: 'PATCH', url: missing, headers: owner.headers, payload: { name: 'X' } })).statusCode).toBe(404);
  });

  it('keeps the credits a pack needs', async () => {
    const owner = await registerOwner(h);
    const pack = (await createPlan(owner, { name: 'Drop-in', kind: 'drop_in', priceAmount: 2500, classCredits: 1 })).json();
    const url = `/v1/orgs/${owner.orgId}/plans/${pack.id}`;
    expect((await h.app.inject({ method: 'PATCH', url, headers: owner.headers, payload: { classCredits: null } })).statusCode).toBe(400);
    expect((await h.app.inject({ method: 'PATCH', url, headers: owner.headers, payload: { classCredits: 2 } })).json().classCredits).toBe(2);
  });

  it('shows members only the plans for sale and stops selling a deactivated plan', async () => {
    const owner = await registerOwner(h);
    const member = await addMemberWithAccount(h, owner.orgId);
    const stranger = await addMemberWithAccount(h, (await registerOwner(h, 'Other Gym')).orgId);
    const kept = (await createPlan(owner, monthly)).json();
    const retired = (await createPlan(owner, { ...monthly, name: 'Founders' })).json();
    const off = await h.app.inject({
      method: 'PATCH',
      url: `/v1/orgs/${owner.orgId}/plans/${retired.id}`,
      headers: owner.headers,
      payload: { active: false },
    });
    expect(off.json().active).toBe(false);

    const mine = await h.app.inject({ url: `/v1/my/orgs/${owner.orgId}/plans`, headers: member.headers });
    expect(mine.statusCode).toBe(200);
    expect(mine.json().map((p: { id: string }) => p.id)).toEqual([kept.id]);
    expect((await h.app.inject({ url: `/v1/orgs/${owner.orgId}/plans`, headers: owner.headers })).json()).toHaveLength(2);
    expect((await h.app.inject({ url: `/v1/my/orgs/${owner.orgId}/plans`, headers: stranger.headers })).statusCode).toBe(404);
    // A member has no staff access.
    expect((await h.app.inject({ url: `/v1/orgs/${owner.orgId}/plans`, headers: member.headers })).statusCode).toBe(404);

    const sold = await h.app.inject({
      method: 'POST',
      url: `/v1/orgs/${owner.orgId}/people/${member.personId}/subscriptions`,
      headers: owner.headers,
      payload: { requestId: randomUUID(), planId: retired.id, payment: { type: 'manual' } },
    });
    expect(sold.statusCode).toBe(400);
  });
});
