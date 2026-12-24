import { memberCode, STEP_SECONDS } from '@openjim/checkin-code';
import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import { addMemberWithAccount, ORIGIN, registerOwner, type Actor, type Harness } from './harness.js';

/** A gym, its members and its kiosks, for tests about checking in. */
export function checkinWorld(h: Harness) {
  type Reply = { statusCode: number; json: () => any };
  const call = (who: Pick<Actor, 'headers'>, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object): Promise<Reply> =>
    h.app.inject({ method, url: `/v1${url}`, headers: who.headers, ...(payload ? { payload } : {}) });
  const ok = async (reply: Promise<Reply>) => {
    const res = await reply;
    expect(res.statusCode, JSON.stringify(res.json())).toBeLessThan(300);
    return res.json();
  };
  const refusal = async (reply: Promise<Reply>): Promise<[number, string]> => {
    const res = await reply;
    return [res.statusCode, res.json().error?.code];
  };

  const addLocation = async (owner: Actor, name: string): Promise<string> =>
    (await ok(call(owner, 'POST', `/orgs/${owner.orgId}/locations`, { name, timezone: 'UTC' }))).id;

  async function gym(settings?: object) {
    const owner = await registerOwner(h);
    const locationId = await addLocation(owner, 'Main floor');
    if (settings) await ok(call(owner, 'PATCH', `/orgs/${owner.orgId}/checkin-settings`, settings));
    return { ...owner, locationId };
  }
  type Gym = Awaited<ReturnType<typeof gym>>;

  /** A class starting in `minutes`, an hour long. */
  const addClass = async (g: Gym, minutes: number, { capacity = 10, locationId = g.locationId, name = 'WOD' } = {}): Promise<string> =>
    (
      await ok(
        call(g, 'POST', `/orgs/${g.orgId}/class-sessions`, {
          locationId,
          name,
          startsAt: new Date(Date.now() + minutes * 60_000).toISOString(),
          durationMinutes: 60,
          capacity,
        }),
      )
    ).id;

  /** A member with an account and, unless `membership` is false, an active membership: unlimited, or with this many credits. */
  async function member(g: Gym, { credits = null as number | null, status = 'active', membership = true } = {}) {
    const person = await addMemberWithAccount(h, g.orgId);
    let subscriptionId = '';
    if (membership) {
      const plan = await h.db.pool.query(
        `insert into plans (org_id, name, kind, price_amount, currency, class_credits) values ($1, 'Pack', 'pack', 1000, 'USD', 10) returning id`,
        [g.orgId],
      );
      const sub = await h.db.pool.query(
        `insert into subscriptions (org_id, person_id, plan_id, status, price_amount, currency, credits_remaining) values ($1, $2, $3, $4, 1000, 'USD', $5) returning id`,
        [g.orgId, person.personId, plan.rows[0].id, status, credits],
      );
      subscriptionId = sub.rows[0].id;
    }
    const credential = async () => ok(call(person, 'POST', `/my/orgs/${g.orgId}/checkin-code`));
    return {
      ...person,
      subscriptionId,
      credential,
      /** The code the member's device shows `steps` time steps from now. */
      code: async (steps = 0) => memberCode(await credential(), Date.now() + steps * STEP_SECONDS * 1000),
      book: (sessionId: string) => ok(call(person, 'POST', `/my/orgs/${g.orgId}/reservations`, { sessionId })),
      checkIn: (sessionId: string, gymCode?: string) => call(person, 'POST', `/my/orgs/${g.orgId}/checkins`, { sessionId, ...(gymCode === undefined ? {} : { gymCode }) }),
    };
  }

  const credits = async (subscriptionId: string): Promise<number | null> =>
    (await h.db.pool.query('select credits_remaining from subscriptions where id = $1', [subscriptionId])).rows[0].credits_remaining;
  const setSubscription = (subscriptionId: string, status: string) => h.db.pool.query('update subscriptions set status = $2 where id = $1', [subscriptionId, status]);

  /** A document everyone at the gym must sign. */
  const addWaiver = (g: Gym) => ok(call(g, 'POST', `/orgs/${g.orgId}/documents`, { name: 'Liability waiver', body: 'I accept the risks.', required: true }));
  const checkinRows = async (g: Gym) => (await h.db.pool.query('select * from checkins where org_id = $1 order by checked_in_at', [g.orgId])).rows;
  const events = async (g: Gym, type: string) =>
    (await h.db.pool.query('select payload from outbox_events where org_id = $1 and type = $2 order by occurred_at, id', [g.orgId, type])).rows.map((r) => r.payload);

  const device = (cookie: string) => ({
    cookie,
    call: (method: 'GET' | 'POST', path: string, payload?: object): Promise<Reply> =>
      h.app.inject({ method, url: `/v1/kiosk${path}`, headers: { cookie, origin: ORIGIN }, ...(payload ? { payload } : {}) }),
    scan(value: string, requestId = randomUUID()) {
      return this.call('POST', '/scan', { value, requestId });
    },
    lookup(name: string, phoneDigits: string) {
      return this.call('POST', '/lookup', { name, phoneDigits, requestId: randomUUID() });
    },
    checkIn(visitId: string, sessionId: string | null) {
      return this.call('POST', '/checkins', { visitId, sessionId });
    },
  });

  const pair = (code: string, headers: Record<string, string> = {}): Promise<Reply & { cookies: Array<{ name: string; value: string }> }> => h.app.inject({ method: 'POST', url: '/v1/kiosk/pair', headers, payload: { code } });
  async function pairWith(code: string) {
    const res = await pair(code);
    expect(res.statusCode).toBe(200);
    const cookie = res.cookies.find((c) => c.name === 'oj_kiosk')!;
    return device(`oj_kiosk=${cookie.value}`);
  }
  async function kiosk(g: Gym, locationId = g.locationId) {
    const made = await ok(call(g, 'POST', `/orgs/${g.orgId}/kiosks`, { name: 'Front door', locationId }));
    return { id: made.id as string, ...(await pairWith(made.pairingCode)) };
  }

  return { call, ok, refusal, gym, addLocation, addClass, member, credits, setSubscription, addWaiver, checkinRows, events, device, pair, pairWith, kiosk };
}
