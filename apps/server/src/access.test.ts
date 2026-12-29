import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addMemberWithAccount, registerOwner, startHarness, type Actor, type Harness } from './test/harness.js';

/**
 * Asks every route of the API for something as someone it is not meant for. A new route is asked too, so one without a
 * check fails here. A route that is open on purpose is added to one of the lists below, with the reason.
 */

/** No account needed: signing in itself, and callers that prove who they are in another way. */
const NO_SESSION = [
  'GET /v1/auth/registration',
  'POST /v1/auth/register',
  'POST /v1/auth/login',
  // Ends whichever session there is, so there may be none.
  'POST /v1/auth/logout',
  // The secret from an email stands in for the password.
  'POST /v1/auth/forgot-password',
  'POST /v1/auth/reset-password',
  'POST /v1/auth/verify-email',
  // Names and descriptions only, the same for every gym.
  'GET /v1/permissions',
  // What a gym shows to strangers, or what a secret in a link opens.
  /^\w+ \/v1\/public\//,
  // Signed by the provider.
  /^POST \/v1\/webhooks\//,
  // A paired tablet has a cookie of its own; pairing takes a code made by staff.
  /^\w+ \/v1\/kiosk(\/|$)/,
];

/** For whoever works at the gym, whatever their role. */
const ANY_STAFF = [
  // What the staff screens need to show anything: the gym, and what it offers and when. Nothing about members.
  'GET /v1/orgs/{orgId}',
  'GET /v1/orgs/{orgId}/locations',
  'GET /v1/orgs/{orgId}/roles',
  'GET /v1/orgs/{orgId}/documents',
  'GET /v1/orgs/{orgId}/tax-rates',
  'GET /v1/orgs/{orgId}/plans',
  'GET /v1/orgs/{orgId}/class-types',
  'GET /v1/orgs/{orgId}/class-series',
  'GET /v1/orgs/{orgId}/class-sessions',
  'GET /v1/orgs/{orgId}/class-sessions/{sessionId}',
  'GET /v1/orgs/{orgId}/appointment-types',
  'GET /v1/orgs/{orgId}/appointment-types/{typeId}/slots',
  'GET /v1/orgs/{orgId}/checkin-settings',
  // Workouts are written for everyone in the class.
  'GET /v1/orgs/{orgId}/training-settings',
  'GET /v1/orgs/{orgId}/movements',
  'GET /v1/orgs/{orgId}/programs',
  'GET /v1/orgs/{orgId}/benchmarks',
  'GET /v1/orgs/{orgId}/workouts',
  'GET /v1/orgs/{orgId}/workouts/{workoutId}',
  'GET /v1/orgs/{orgId}/class-sessions/{sessionId}/workout',
  'GET /v1/orgs/{orgId}/workout-display',
  // Members see it too; private results are left out for both.
  'GET /v1/orgs/{orgId}/workout-parts/{partId}/leaderboard',
];

/** Everyone may do these for themselves. For anybody else they need a permission, which the tests of each module cover. */
const OWN_ONLY = [
  // Coaches with their own classes, profile and calendar, whatever their role.
  /^\w+ \/v1\/orgs\/{orgId}\/coaching\//,
  'GET /v1/orgs/{orgId}/time-off',
  'POST /v1/orgs/{orgId}/time-off',
  'POST /v1/orgs/{orgId}/time-off/{timeOffId}/cancel',
  // Asking for cover for a class of one's own, and answering when asked.
  'POST /v1/orgs/{orgId}/class-sessions/{sessionId}/cover',
  /^\w+ \/v1\/orgs\/{orgId}\/cover-requests/,
  // A coach's appointments with their own clients. Someone else's are "not found".
  'GET /v1/orgs/{orgId}/appointments',
  'GET /v1/orgs/{orgId}/appointments/{appointmentId}',
  'POST /v1/orgs/{orgId}/appointments/{appointmentId}/move',
  'POST /v1/orgs/{orgId}/appointments/{appointmentId}/cancel',
  'POST /v1/orgs/{orgId}/appointment-bookings/{bookingId}/cancel',
  'POST /v1/orgs/{orgId}/appointment-bookings/{bookingId}/outcome',
  'POST /v1/orgs/{orgId}/appointment-bookings/{bookingId}/series/cancel',
  // Which notifications someone on the staff wants on their own phone.
  /^\w+ \/v1\/orgs\/{orgId}\/push-preferences$/,
];

/** What `sample` cannot know: rules that a schema does not state, or states only as a pattern. */
const FIELDS: Record<string, unknown> = { timezone: 'UTC', startTime: '10:00', time: '10:00' };
const EXTRA: Record<string, object> = {
  'POST /v1/orgs/{orgId}/plans': { kind: 'pack', classCredits: 1 },
  'POST /v1/orgs/{orgId}/coach-candidates': { startsAt: '2030-01-01T10:00:00.000Z' },
  'POST /v1/orgs/{orgId}/pay-periods/{periodId}/corrections': { minutes: 1 },
  'POST /v1/orgs/{orgId}/workout-parts/{partId}/results': { score: { type: 'rounds_reps', rounds: 1, reps: 0 } },
  'POST /v1/my/orgs/{orgId}/workout-parts/{partId}/results': { score: { type: 'rounds_reps', rounds: 1, reps: 0 } },
};

const listed = (list: Array<string | RegExp>, route: string) => list.some((l) => (typeof l === 'string' ? l === route : l.test(route)));

interface Schema {
  $ref?: string;
  type?: string | string[];
  enum?: unknown[];
  const?: unknown;
  format?: string;
  pattern?: string;
  minLength?: number;
  minimum?: number;
  exclusiveMinimum?: number;
  minItems?: number;
  items?: Schema;
  properties?: Record<string, Schema>;
  required?: string[];
  anyOf?: Schema[];
  oneOf?: Schema[];
  allOf?: Schema[];
  default?: unknown;
}
interface Operation {
  parameters?: Array<{ name: string; in: string; required?: boolean; schema: Schema }>;
  requestBody?: { content: Record<string, { schema: Schema }> };
}
interface Route {
  name: string;
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path: string;
  operation: Operation;
}

let h: Harness;
let routes: Route[];
let schemas: Record<string, Schema>;
let gym: Actor;
let member: Actor & { personId: string };
let otherStaff: Actor;
let powerless: Actor;

/** The least a schema accepts, so that a refusal is about the caller and not about the request. */
function sample(schema: Schema, name = ''): unknown {
  if (schema.$ref) return sample(schemas[schema.$ref.split('/').at(-1)!]!, name);
  if (schema.const !== undefined) return schema.const;
  if (schema.enum) return schema.enum[0];
  if (name in FIELDS) return FIELDS[name];
  const choice = schema.anyOf ?? schema.oneOf;
  if (choice) return sample(choice[0]!, name);
  if (schema.allOf) return Object.assign({}, ...schema.allOf.map((s) => sample(s, name)));
  const type = Array.isArray(schema.type) ? schema.type[0] : schema.type;
  if (type === 'object') return Object.fromEntries((schema.required ?? []).map((key) => [key, sample(schema.properties?.[key] ?? {}, key)]));
  if (type === 'array') return Array.from({ length: schema.minItems ?? 0 }, () => sample(schema.items ?? {}, name));
  if (type === 'integer' || type === 'number') return schema.minimum ?? (schema.exclusiveMinimum ?? 0) + 1;
  if (type === 'boolean') return true;
  if (type !== 'string') return null;
  if (schema.format === 'uuid') return randomUUID();
  if (schema.format === 'email') return 'someone@example.com';
  if (schema.format === 'uri') return 'https://example.com';
  if (schema.format === 'date') return '2030-01-01';
  if (schema.format === 'date-time') return '2030-01-01T10:00:00.000Z';
  return 'x'.repeat(Math.max(schema.minLength ?? 1, 1));
}

async function ask(route: Route, orgId: string, who?: { headers: Record<string, string> }): Promise<{ status: number; message: string }> {
  const query = new URLSearchParams();
  let path = route.path;
  for (const p of route.operation.parameters ?? []) {
    const value = p.name === 'orgId' ? orgId : String(sample(p.schema, p.name));
    if (p.in === 'path') path = path.replace(`{${p.name}}`, encodeURIComponent(value));
    else if (p.in === 'query' && p.required) query.set(p.name, value);
  }
  const body = route.operation.requestBody?.content['application/json']?.schema;
  const res = await h.app.inject({
    method: route.method,
    url: `${path}?${query}`,
    ...(who ? { headers: who.headers } : {}),
    ...(body ? { payload: { ...(sample(body) as object), ...EXTRA[route.name] } } : {}),
  });
  return { status: res.statusCode, message: res.statusCode < 300 ? '' : (res.json().error?.message ?? '') };
}

/** Asks all of them and names those that answered anything else. */
async function answers(asked: Route[], orgId: string, who: { headers: Record<string, string> } | undefined, expected: { status: number; message?: string }) {
  const wrong: string[] = [];
  for (const route of asked) {
    const { status, message } = await ask(route, orgId, who);
    if (status !== expected.status || (expected.message && message !== expected.message)) wrong.push(`${route.name}: ${status} ${message}`);
  }
  return wrong;
}

beforeAll(async () => {
  h = await startHarness();
  const { paths, components } = h.app.swagger() as unknown as { paths: Record<string, Record<string, Operation>>; components: { schemas: typeof schemas } };
  schemas = components.schemas;
  routes = Object.entries(paths).flatMap(([path, operations]) =>
    Object.entries(operations).map(([method, operation]) => ({ name: `${method.toUpperCase()} ${path}`, method: method.toUpperCase() as Route['method'], path, operation })),
  );
  const owner = await registerOwner(h);
  gym = owner;
  member = await addMemberWithAccount(h, owner.orgId);
  otherStaff = await registerOwner(h, 'Another gym');
  const role = await h.app.inject({ method: 'POST', url: `/v1/orgs/${owner.orgId}/roles`, headers: owner.headers, payload: { name: 'Nothing', permissions: [] } });
  expect(role.statusCode).toBe(201);
  powerless = { ...(await addMemberWithAccount(h, otherStaff.orgId)), orgId: owner.orgId };
  await h.db.pool.query('insert into org_members (org_id, user_id, role_id) values ($1, $2, $3)', [owner.orgId, powerless.userId, role.json().id]);
});
afterAll(() => h.close());

const NOT_THEIRS = { status: 404, message: 'Organization not found' };
const ofStaff = () => routes.filter((r) => r.path.startsWith('/v1/orgs/{orgId}'));
const ofMembers = () => routes.filter((r) => r.path.startsWith('/v1/my/orgs/{orgId}'));

it('knows every route it is told to leave out', () => {
  for (const entry of [...NO_SESSION, ...ANY_STAFF, ...OWN_ONLY]) expect(routes.some((r) => listed([entry], r.name)), String(entry)).toBe(true);
  // These are only about the account that asks. Whatever is about one gym is asked below, so nothing may live anywhere else without being listed.
  const elsewhere = routes.filter((r) => !ofStaff().includes(r) && !ofMembers().includes(r) && !listed(NO_SESSION, r.name));
  expect(elsewhere.map((r) => r.name)).toEqual(['POST /v1/auth/resend-verification', 'GET /v1/me', 'GET /v1/me/deletion', 'POST /v1/me/deletion', 'GET /v1/me/device', 'PUT /v1/me/device', 'DELETE /v1/me/device']);
});

it('refuses everyone without a session', async () => {
  expect(await answers(routes.filter((r) => !listed(NO_SESSION, r.name)), gym.orgId, undefined, { status: 401 })).toEqual([]);
});

it('keeps members out of everything for staff', async () => {
  expect(await answers(ofStaff(), gym.orgId, member, NOT_THEIRS)).toEqual([]);
});

it('keeps the staff of another gym out of everything', async () => {
  expect(await answers([...ofStaff(), ...ofMembers()], gym.orgId, otherStaff, NOT_THEIRS)).toEqual([]);
});

it('keeps staff without a permission out of everything but what the lists name', async () => {
  const open = [...ANY_STAFF, ...OWN_ONLY];
  expect(await answers(ofStaff().filter((r) => !listed(open, r.name)), gym.orgId, powerless, { status: 403 })).toEqual([]);
  // An entry whose route has got a check since then no longer belongs on a list.
  const checked = (await answers(ofStaff().filter((r) => listed(open, r.name)), gym.orgId, powerless, { status: 200 })).filter((a) => a.includes(': 403 '));
  expect(checked).toEqual([]);
  // Working at a gym does not make anyone a member of it.
  expect(await answers(ofMembers(), gym.orgId, powerless, NOT_THEIRS)).toEqual([]);
});

describe('acting for someone else', () => {
  type Member = Actor & { personId: string };
  const as = (who: Actor, personId: string) => ({ headers: { ...who.headers, 'x-person-id': personId } });
  let guardian: Member;
  let adult: Member;
  let payer: Member;
  let formerGuardian: Member;
  let child: string;
  let grownUp: string;
  let strangersChild: string;
  let childElsewhere: string;

  async function family(owner: Actor, parent: Member, childName: string) {
    const res = await h.app.inject({
      method: 'POST',
      url: `/v1/orgs/${owner.orgId}/families`,
      headers: owner.headers,
      payload: { personId: parent.personId, role: 'guardian', with: { newPerson: { firstName: childName, lastName: 'Member' }, role: 'child' } },
    });
    expect(res.statusCode).toBe(201);
    const { id, people } = res.json();
    const member = (method: 'POST' | 'PATCH' | 'DELETE', path: string, payload?: object) =>
      h.app.inject({ method, url: `/v1/orgs/${owner.orgId}/families/${id}/${path}`, headers: owner.headers, ...(payload ? { payload } : {}) });
    return { id: id as string, child: people.find((p: { role: string }) => p.role === 'child').personId as string, member };
  }

  beforeAll(async () => {
    [guardian, adult, payer, formerGuardian] = [await addMemberWithAccount(h, gym.orgId), await addMemberWithAccount(h, gym.orgId), await addMemberWithAccount(h, gym.orgId), await addMemberWithAccount(h, gym.orgId)];
    const own = await family(gym, guardian, 'Kim');
    child = own.child;
    await own.member('POST', 'members', { personId: adult.personId, role: 'adult' });
    await own.member('POST', 'members', { personId: payer.personId, role: 'adult' });
    await h.app.inject({ method: 'PUT', url: `/v1/orgs/${gym.orgId}/families/${own.id}/payer`, headers: gym.headers, payload: { payerId: payer.personId } });
    const grown = await own.member('POST', 'members', { newPerson: { firstName: 'Gus', lastName: 'Member' }, role: 'child' });
    grownUp = grown.json().people.find((p: { firstName: string }) => p.firstName === 'Gus').personId;
    expect((await own.member('PATCH', `members/${grownUp}`, { role: 'adult' })).statusCode).toBe(200);
    await own.member('POST', 'members', { personId: formerGuardian.personId, role: 'guardian' });
    expect((await own.member('DELETE', `members/${formerGuardian.personId}`)).statusCode).toBe(204);
    strangersChild = (await family(gym, await addMemberWithAccount(h, gym.orgId), 'Lou')).child;
    // The same account is a guardian at another gym too, which gives it nothing here.
    const elsewhere = await h.db.pool.query("insert into people (org_id, user_id, first_name, last_name) values ($1, $2, 'Mia', 'Member') returning id", [otherStaff.orgId, guardian.userId]);
    childElsewhere = (await family(otherStaff, { ...guardian, personId: elsewhere.rows[0].id }, 'Max')).child;
  });

  const NOBODY = { status: 404, message: 'Person not found' };

  it.each<[string, () => { headers: Record<string, string> }]>([
    ['somebody who does not exist', () => as(guardian, randomUUID())],
    ['a member who is no relation', () => as(guardian, member.personId)],
    ['the child of another family', () => as(guardian, strangersChild)],
    ['their child at another gym', () => as(guardian, childElsewhere)],
    ['another adult of the family', () => as(guardian, adult.personId)],
    ['the one who pays for the family', () => as(guardian, payer.personId)],
    ['a child who has become an adult', () => as(guardian, grownUp)],
    ['a child, as an adult who is not its guardian', () => as(adult, child)],
    ['a child, as the payer who is not its guardian', () => as(payer, child)],
    ['a child, as somebody who was its guardian', () => as(formerGuardian, child)],
    ['a child, as a member who is no relation', () => as(member, child)],
  ])('is refused on every route for %s', async (_whom, who) => {
    expect(await answers(ofMembers(), gym.orgId, who(), NOBODY)).toEqual([]);
  });

  it('is open on every route to a guardian for their child', async () => {
    const refused = (await answers(ofMembers(), gym.orgId, as(guardian, child), { status: 200 })).filter((a) => a.endsWith(NOBODY.message));
    expect(refused).toEqual([]);
  });

  it('gives a guardian nothing on the routes for staff', async () => {
    expect(await answers(ofStaff(), gym.orgId, as(guardian, child), NOT_THEIRS)).toEqual([]);
  });
});
