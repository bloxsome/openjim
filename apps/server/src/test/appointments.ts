import { randomUUID } from 'node:crypto';
import type { LightMyRequestResponse } from 'fastify';
import { FAKE_METHODS } from '@openjim/provider-kit';
import { expect } from 'vitest';
import { addDays } from '../lib/time.js';
import { coachingKit } from './coaching.js';
import { addMemberWithAccount, addStaff, registerOwner, type Actor, type Harness } from './harness.js';

/** A gym with a coach who works every day from 6 to 20 and gives personal training, for tests about appointments. */
export function appointmentWorld(h: Harness) {
  const kit = coachingKit(h);
  const { call, ok } = kit;
  type Reply = Promise<LightMyRequestResponse>;
  type Method = 'GET' | 'POST' | 'DELETE';
  const my = (who: Actor, method: Method, path: string, payload?: object): Reply =>
    h.app.inject({ method, url: `/v1/my/orgs/${who.orgId}${path}`, headers: who.headers, ...(payload ? { payload } : {}) });
  const open = (method: Method, path: string, payload?: object): Reply => h.app.inject({ method, url: `/v1/public${path}`, ...(payload ? { payload } : {}) });

  /** A time some days from now, on the clock in UTC. */
  const at = (days: number, time: string) => `${addDays(new Date().toISOString().slice(0, 10), days)}T${time}:00.000Z`;

  const created = async (reply: Reply) => {
    const res = await reply;
    expect(res.statusCode, res.body).toBeLessThan(300);
    return res.json();
  };

  async function gym(type: object = {}, timezone = 'UTC') {
    const owner = await registerOwner(h);
    await h.db.pool.query("update orgs set payment_provider = 'fake' where id = $1", [owner.orgId]);
    const locationId = await kit.addLocation(owner, timezone, 'Main floor');
    const addCoach = async (name: string) => {
      const coach = await addStaff(h, owner, 'Coach');
      await kit.makeCoach(owner, coach, name);
      const weekly = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ locationId, weekday, startTime: '06:00', endTime: '20:00' }));
      await ok(coach, 'PUT', `/coaches/${coach.userId}/hours`, { weekly });
      return coach;
    };
    const coach = await addCoach('Alex Coach');
    const addType = (extra: object = {}) => ok(owner, 'POST', '/appointment-types', { name: 'Personal training', durationMinutes: 60, priceAmount: 5000, ...extra });
    const pt = await addType(type);

    /** A pack of credits, or with null an unlimited membership, for these types. */
    async function sell(personId: string, credits: number | null, appointmentTypeIds: string[] = [pt.id], extra: object = {}): Promise<string> {
      const kind = credits === null ? { kind: 'recurring', intervalUnit: 'month' } : { kind: 'pack', classCredits: credits };
      const plan = await ok(owner, 'POST', '/plans', { name: credits === null ? 'Coached' : `${credits} sessions`, priceAmount: 0, classTypeIds: [], openGym: false, appointmentTypeIds, ...kind, ...extra });
      return (await ok(owner, 'POST', `/people/${personId}/subscriptions`, { requestId: randomUUID(), planId: plan.id, payment: { type: 'manual' } })).subscription.id;
    }
    async function member() {
      const person = await addMemberWithAccount(h, owner.orgId);
      /** Save a payment method and return its id. */
      const card = async (providerMethodId: string = FAKE_METHODS.ok): Promise<string> => {
        const setup = await created(my(person, 'POST', '/payment-methods/setup', {}));
        h.fake.attachMethod({ providerCustomerId: setup.data.customerId }, providerMethodId);
        return (await created(my(person, 'POST', '/payment-methods', { providerMethodId }))).id;
      };
      return { ...person, card };
    }
    const place = (startsAt: string, extra: object = {}) => ({ requestId: randomUUID(), typeId: pt.id, coachUserId: coach.userId, locationId, startsAt, ...extra });
    const book = (who: Actor, startsAt: string, payment?: object, extra: object = {}): Reply => my(who, 'POST', '/appointments', { ...place(startsAt, extra), ...(payment ? { payment } : {}) });
    const staffBook = (personId: string, startsAt: string, extra: object = {}, by: Actor = owner): Reply =>
      call(by, 'POST', '/appointments', { personId, payment: { type: 'free' }, ...place(startsAt), ...extra });
    const slots = async (from: string, to: string, extra = ''): Promise<string[]> =>
      (await ok(owner, 'GET', `/appointment-types/${pt.id}/slots?from=${from}&to=${to}${extra}`)).map((s: { startsAt: string }) => s.startsAt);
    return { owner, coach, locationId, pt, addCoach, addType, sell, member, place, book, staffBook, slots };
  }

  const refusal = async (reply: Reply): Promise<[number, string]> => {
    const res = await reply;
    return [res.statusCode, res.json().error?.code];
  };
  const credits = async (subscriptionId: string): Promise<number> => (await h.db.pool.query('select credits_remaining from subscriptions where id = $1', [subscriptionId])).rows[0].credits_remaining;
  const events = async (orgId: string, prefix = 'appointment.') =>
    (await h.db.pool.query('select type from outbox_events where org_id = $1 and starts_with(type, $2) order by occurred_at, id', [orgId, prefix])).rows.map((r) => r.type as string);
  /** Move an appointment in time, which the API refuses to do into the past. */
  const shift = (appointmentId: string, minutesFromNow: number) =>
    h.db.pool.query(
      `update appointments set starts_at = $2, ends_at = $2::timestamptz + (ends_at - starts_at), blocked_from = $2::timestamptz - (starts_at - blocked_from),
         blocked_to = $2::timestamptz + (blocked_to - starts_at) where id = $1`,
      [appointmentId, new Date(Date.now() + minutesFromNow * 60_000).toISOString()],
    );
  /** Subjects of the emails sent to a member. */
  async function mail(orgId: string, address: string): Promise<string[]> {
    await h.processEvents(orgId);
    await h.deliverMessages(orgId);
    return h.email.sent.filter((m) => m.input.to.address === address).map((m) => m.input.subject);
  }

  return { ...kit, my, open, at, gym, created, refusal, credits, events, shift, mail };
}
