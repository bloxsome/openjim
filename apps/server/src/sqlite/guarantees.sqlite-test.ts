/**
 * What PostgreSQL's row locks and row-level security promise, asked of SQLite. Two tests of billing.test.ts hold such
 * locks by hand and cannot pass here; "ending a membership" below asks the same of the outcome instead.
 */
import { randomUUID } from 'node:crypto';
import { FAKE_METHODS } from '@openjim/provider-kit';
import { eq } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';
import { invoices, people } from '../db/schema.js';
import { addLocation, addMemberWithCredits, creditsOf, harnessForFile, registerOwner } from '../test/harness.js';
import { membershipKit } from '../test/memberships.js';

const h = harnessForFile();
const kit = membershipKit(h);
const DAY = 86_400_000;

describe('a transaction', () => {
  it('leaves nothing behind when it fails, and only its own part when a part of it does', async () => {
    const { orgId } = await registerOwner(h);
    const person = (firstName: string) => ({ orgId, firstName, lastName: 'Kept' });
    const names = async () => (await h.db.withOrg(orgId, (tx) => tx.select({ name: people.firstName }).from(people).where(eq(people.lastName, 'Kept')))).map((p) => p.name).toSorted();
    await expect(
      h.db.withOrg(orgId, async (tx) => {
        await tx.insert(people).values(person('Gone'));
        throw new Error('stop');
      }),
    ).rejects.toThrow('stop');
    expect(await names()).toEqual([]);
    await h.db.withOrg(orgId, async (tx) => {
      await tx.insert(people).values(person('Outer'));
      await tx.transaction(async (inner) => {
        await inner.insert(people).values(person('Inner'));
        throw new Error('stop');
      }).catch(() => {});
      await tx.insert(people).values(person('Later'));
    });
    expect(await names()).toEqual(['Later', 'Outer']);
  });

  it('does not see or join what another is doing, however they overlap', async () => {
    const { orgId } = await registerOwner(h);
    const count = (tx: Parameters<Parameters<typeof h.db.withOrg>[1]>[0]) => tx.select({ id: people.id }).from(people).then((all) => all.length);
    const steps = await Promise.all(
      Array.from({ length: 8 }, () =>
        h.db.withOrg(orgId, async (tx) => {
          const before = await count(tx);
          await new Promise((resolve) => setTimeout(resolve, 5));
          await tx.insert(people).values({ orgId, firstName: 'N', lastName: 'N' });
          return (await count(tx)) - before;
        }),
      ),
    );
    expect(steps).toEqual(Array.from({ length: 8 }, () => 1));
  });

  it('refuses an invoice that is not the sum of its lines, when it ends', async () => {
    const gym = await kit.gym();
    const mia = await gym.member();
    const subscriptionId = (await gym.sell(mia, (await gym.plan()).id)).id;
    const [invoice] = await kit.rows('select id from invoices where subscription_id = $1', subscriptionId);
    await expect(h.db.withOrg(gym.owner.orgId, (tx) => tx.update(invoices).set({ amount: 14_999 }).where(eq(invoices.id, invoice!.id)))).rejects.toThrow('sum of its lines');
    expect((await kit.rows('select amount from invoices where id = $1', invoice!.id))[0]!.amount).toBe(15000);
  });
});

describe('gyms', () => {
  it('cannot read, change or remove what is of another, also when a query forgets to say whose it wants', async () => {
    const [a, b] = [await registerOwner(h), await registerOwner(h)];
    const [ann] = await h.db.withOrg(a.orgId, (tx) => tx.insert(people).values({ orgId: a.orgId, firstName: 'Ann', lastName: 'A' }).returning());
    await h.db.withOrg(b.orgId, async (tx) => {
      expect(await tx.select().from(people).where(eq(people.id, ann!.id))).toEqual([]);
      expect(await tx.update(people).set({ firstName: 'Taken' }).where(eq(people.id, ann!.id)).returning()).toEqual([]);
      expect(await tx.delete(people).where(eq(people.id, ann!.id)).returning()).toEqual([]);
    });
    expect((await kit.rows('select first_name from people where id = $1', ann!.id))[0]!.first_name).toBe('Ann');
  });
});

describe('the one writer', () => {
  it('is free while the payment provider thinks', async () => {
    const gym = await kit.gym();
    const mia = await gym.member();
    const plan = await gym.plan();
    const other = await addMemberWithCredits(h, gym.owner.orgId, 5);
    const session = await h.app.inject({
      method: 'POST', url: `/v1/orgs/${gym.owner.orgId}/class-sessions`, headers: gym.owner.headers,
      payload: { locationId: await addLocation(h, gym.owner, 'UTC', 'Hall'), name: 'WOD', startsAt: new Date(Date.now() + DAY).toISOString(), durationMinutes: 60, capacity: 5 },
    });
    const real = h.fake.charge.bind(h.fake);
    const order: string[] = [];
    let asked!: () => void;
    let answer!: () => void;
    const beingAsked = new Promise<void>((resolve) => (asked = resolve));
    const answered = new Promise<void>((resolve) => (answer = resolve));
    vi.spyOn(h.fake, 'charge').mockImplementationOnce(async (account, input) => {
      asked();
      await answered;
      return real(account, input);
    });
    const sale = gym.sell(mia, plan.id).then((s) => (order.push('sold'), s));
    await beingAsked;
    const booked = await h.app.inject({ method: 'POST', url: `/v1/orgs/${gym.owner.orgId}/class-sessions/${session.json().id}/reservations`, headers: gym.owner.headers, payload: { personId: other.personId } });
    order.push('booked');
    expect(booked.statusCode, booked.body).toBe(201);
    answer();
    expect((await sale).status).toBe('active');
    expect(order).toEqual(['booked', 'sold']);
    expect(await creditsOf(h, other.subscriptionId)).toBe(4);
  });

  it('charges once for a request that is sent several times at once', async () => {
    const gym = await kit.gym();
    const mia = await gym.member();
    const plan = await gym.plan();
    const payload = { requestId: randomUUID(), planId: plan.id, payment: { type: 'method', paymentMethodId: mia.methodId } };
    const replies = await Promise.all(Array.from({ length: 4 }, () => h.app.inject({ method: 'POST', url: `/v1/orgs/${gym.owner.orgId}/people/${mia.personId}/subscriptions`, headers: gym.owner.headers, payload })));
    expect(replies.every((r) => [200, 201, 409].includes(r.statusCode)), replies.map((r) => r.body).join('\n')).toBe(true);
    expect(await kit.rows("select status from payments where org_id = $1", gym.owner.orgId)).toEqual([{ status: 'succeeded' }]);
  });
});

describe('ending a membership', () => {
  it('while its charge is being tried again never leaves money taken for an invoice that is void', async () => {
    const FEB = new Date('2024-02-29T10:00:00Z');
    const outcomes = new Set<string>();
    for (const cancelFirst of [true, false, true, false]) {
      const gym = await kit.gym();
      const mia = await gym.member();
      const id = await gym.sold(mia, (await gym.plan()).id, '2024-01-29T10:00:00Z');
      await kit.rows('update subscriptions set payment_method_id = $2 where id = $1', id, await mia.card(FAKE_METHODS.decline));
      await h.runJob('billing.renewals', FEB);
      await kit.rows('update subscriptions set payment_method_id = $2 where id = $1', id, mia.methodId);
      const cancel = () => h.app.inject({ method: 'POST', url: `/v1/orgs/${gym.owner.orgId}/subscriptions/${id}/cancel`, headers: gym.owner.headers, payload: { atPeriodEnd: false } });
      const retry = () => h.runJob('billing.retries', new Date(FEB.getTime() + 3 * DAY));
      const both = cancelFirst ? [cancel(), retry()] : [retry(), cancel()];
      await Promise.all(both);
      const [, renewal] = await kit.rows('select id, status from invoices where subscription_id = $1 order by period_start', id);
      const taken = await kit.rows("select amount - refunded_amount as kept from payments where invoice_id = $1 and status = 'succeeded'", renewal!.id);
      expect(renewal!.status === 'void' ? taken : [], renewal!.status).toEqual([]);
      if (renewal!.status === 'paid') expect(taken).toHaveLength(1);
      outcomes.add(renewal!.status);
    }
    expect([...outcomes].every((o) => o === 'void' || o === 'paid')).toBe(true);
  });
});
