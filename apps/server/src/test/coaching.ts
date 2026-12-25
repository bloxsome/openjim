import type { LightMyRequestResponse } from 'fastify';
import { expect } from 'vitest';
import type { Actor, Harness } from './harness.js';

/** Shorthand for the coaching tests: JSON calls inside one gym, and a gym with a location and coaches. */
export function coachingKit(h: Harness) {
  type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  const call = (actor: Actor, method: Method, path: string, payload?: object): Promise<LightMyRequestResponse> =>
    h.app.inject({ method, url: `/v1/orgs/${actor.orgId}${path}`, headers: actor.headers, ...(payload ? { payload } : {}) });

  async function ok<T = any>(actor: Actor, method: Method, path: string, payload?: object): Promise<T> {
    const res = await call(actor, method, path, payload);
    expect(res.statusCode, `${method} ${path}: ${res.body}`).toBeLessThan(300);
    return res.statusCode === 204 ? (undefined as T) : res.json();
  }

  const addLocation = async (owner: Actor, timezone = 'UTC', name = `Gym ${timezone}`): Promise<string> => (await ok(owner, 'POST', '/locations', { name, timezone })).id;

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
  return { call, ok, addLocation, makeCoach, addClass, shift, mail, inbox };
}
