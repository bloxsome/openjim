import type { LightMyRequestResponse } from 'fastify';
import { expect } from 'vitest';
import { addLocation, orgCaller, refusal, type Actor, type Harness, type Method } from './harness.js';

/**
 * Shorthand for the coaching tests, and what the membership and appointment kits start from:
 * JSON calls inside one gym, and a gym with a location and coaches.
 */
export function coachingKit(h: Harness) {
  const call = orgCaller(h);
  /** Call the API as a member of the gym. */
  const my = (who: Actor, method: 'GET' | 'POST' | 'DELETE', path: string, payload?: object): Promise<LightMyRequestResponse> =>
    h.app.inject({ method, url: `/v1/my/orgs/${who.orgId}${path}`, headers: who.headers, ...(payload ? { payload } : {}) });

  async function ok<T = any>(actor: Actor, method: Method, path: string, payload?: object): Promise<T> {
    const res = await call(actor, method, path, payload);
    expect(res.statusCode, `${method} ${path}: ${res.body}`).toBeLessThan(300);
    return res.statusCode === 204 ? (undefined as T) : res.json();
  }

  const makeCoach = (owner: Actor, coach: Actor, name: string, extra: object = {}) =>
    ok(owner, 'PUT', `/coaches/${coach.userId}`, { name, photoUrl: null, bio: null, active: true, classTypeIds: null, ...extra });

  const addClass = async (owner: Actor, locationId: string, startsAt: Date, extra: object = {}): Promise<string> =>
    (await ok(owner, 'POST', '/class-sessions', { locationId, name: 'Yoga', startsAt: startsAt.toISOString(), durationMinutes: 60, capacity: 10, ...extra })).id;

  /** Move a class into the past, which the API does not do. */
  const shift = (sessionId: string, startsAt: Date, minutes = 60) =>
    h.db.pool.query("update class_sessions set starts_at = $2, ends_at = $2::timestamptz + $3 * interval '1 minute' where id = $1", [sessionId, startsAt.toISOString(), minutes]);

  /** Subjects of the emails sent to an address, in order. */
  async function mail(orgId: string, address: string): Promise<string[]> {
    await h.processEvents(orgId);
    await h.deliverMessages(orgId);
    return h.email.sent.filter((m) => m.input.to.address === address).map((m) => m.input.subject);
  }

  /** Subjects of the emails someone was sent, in order, apart from the invitation to join the staff. */
  async function inbox(actor: Actor): Promise<string[]> {
    const { rows } = await h.db.pool.query('select email from users where id = $1', [actor.userId]);
    return (await mail(actor.orgId, rows[0].email)).filter((s) => !s.startsWith('Join '));
  }
  /** The types of a gym's events that start with this, the earliest first. */
  const eventTypes = async (orgId: string, prefix: string): Promise<string[]> =>
    (await h.db.pool.query('select type from outbox_events where org_id = $1 and starts_with(type, $2) order by occurred_at, id', [orgId, prefix])).rows.map((r) => r.type);
  return {
    call, my, ok, refusal, mail, eventTypes, makeCoach, addClass, shift, inbox,
    addLocation: (owner: Actor, timezone?: string, name?: string) => addLocation(h, owner, timezone, name),
  };
}
