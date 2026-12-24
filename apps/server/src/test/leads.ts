import type { LightMyRequestResponse } from 'fastify';
import { expect } from 'vitest';
import { issueFormToken } from '../modules/leads/enquiries.js';
import { addStaff, registerOwner, unique, type Actor, type Harness } from './harness.js';

/** Requests and set-up shared by the lead tests. */
export function leadKit(h: () => Harness) {
  const call = (actor: Actor, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, payload?: object): Promise<LightMyRequestResponse> =>
    h().app.inject({ method, url: `/v1/orgs/${actor.orgId}${path}`, headers: actor.headers, ...(payload ? { payload } : {}) });

  const ok = async (actor: Actor, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, payload?: object) => {
    const res = await call(actor, method, path, payload);
    expect(res.statusCode, res.body).toBeLessThan(300);
    return res.json();
  };

  const publicPost = (path: string, payload: object, headers: Record<string, string> = {}): Promise<LightMyRequestResponse> =>
    h().app.inject({ method: 'POST', url: `/v1/public${path}`, payload, headers });

  /** A gym with a location, its form open, and trials as given. */
  async function gym(settings: object = {}) {
    const owner = await registerOwner(h());
    const location = await ok(owner, 'POST', '/locations', { name: 'Main floor', timezone: 'UTC' });
    await ok(owner, 'PATCH', '/lead-settings', { formEnabled: true, ...settings });
    return { ...owner, locationId: location.id as string };
  }
  type Gym = Awaited<ReturnType<typeof gym>>;

  /** A form token as old as a person would take to fill in the form. */
  async function formToken(owner: Actor, ageSeconds = 30): Promise<string> {
    const { rows } = await h().db.pool.query('select form_secret from lead_settings where org_id = $1', [owner.orgId]);
    return issueFormToken(rows[0].form_secret, new Date(Date.now() - ageSeconds * 1000));
  }

  const newEmail = () => `lead-${unique()}@example.com`;

  async function enquire(g: Gym, fields: object = {}, headers: Record<string, string> = {}) {
    const payload = { token: await formToken(g), firstName: 'Lena', lastName: 'Lead', email: newEmail(), ...fields };
    return publicPost(`/orgs/${g.slug}/enquiries`, payload, headers);
  }

  /** The people a gym knows, straight from the database. */
  const peopleOf = async (owner: Actor) => (await h().db.pool.query('select * from people where org_id = $1 order by created_at, id', [owner.orgId])).rows;

  const eventsOf = async (owner: Actor, type: string) =>
    (await h().db.pool.query('select payload from outbox_events where org_id = $1 and type = $2 order by occurred_at, id', [owner.orgId, type])).rows.map((r) => r.payload);

  const messagesOf = async (owner: Actor, templateKey: string) =>
    (await h().db.pool.query('select * from messages where org_id = $1 and template_key = $2 order by created_at, id', [owner.orgId, templateKey])).rows;

  async function addSession(g: Gym, inHours: number, opts: { capacity?: number; classTypeId?: string } = {}): Promise<string> {
    const session = await ok(g, 'POST', '/class-sessions', {
      locationId: g.locationId, name: 'Foundations', startsAt: new Date(Date.now() + inHours * 3_600_000).toISOString(), durationMinutes: 60, capacity: 10, ...opts,
    });
    return session.id;
  }

  const addLead = async (g: Gym, fields: object = {}): Promise<{ id: string; email: string }> =>
    ok(g, 'POST', '/people', { firstName: 'Lena', lastName: 'Lead', email: newEmail(), ...fields });

  /** The token at the end of a link to a free trial. */
  async function trialToken(g: Gym, personId: string): Promise<string> {
    return new URL((await ok(g, 'POST', `/people/${personId}/trial-link`)).url).hash.slice(1);
  }

  return {
    call, ok, publicPost, gym, formToken, newEmail, enquire, peopleOf, eventsOf, messagesOf, addSession, addLead, trialToken,
    addStaff: (g: Gym, role: string) => addStaff(h(), g, role),
  };
}
