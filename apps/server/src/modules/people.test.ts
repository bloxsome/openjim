import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addMemberWithAccount, addStaff, registerOwner, startHarness, unique, type Actor, type Harness } from '../test/harness.js';

let h: Harness;

beforeAll(async () => {
  h = await startHarness();
});

afterAll(async () => {
  await h.close();
});

async function createPerson(actor: Actor, payload: Record<string, unknown>) {
  const res = await h.app.inject({ method: 'POST', url: `/v1/orgs/${actor.orgId}/people`, headers: actor.headers, payload });
  expect(res.statusCode).toBe(201);
  return res.json();
}

async function eventsOf(orgId: string, type: string) {
  const res = await h.db.pool.query('select payload from outbox_events where org_id = $1 and type = $2 order by occurred_at', [orgId, type]);
  return res.rows.map((r) => r.payload);
}

describe('people (staff)', () => {
  it('creates, reads and updates a profile without exposing the account id', async () => {
    const owner = await registerOwner(h);
    const email = `lee-${unique()}@example.com`;
    const person = await createPerson(owner, { firstName: 'Lee', lastName: 'Lifter', email, phone: '555 0100', notes: 'Bad knee' });
    expect(person).toMatchObject({ orgId: owner.orgId, firstName: 'Lee', lastName: 'Lifter', email, status: 'lead', hasAccount: false });
    expect(person).not.toHaveProperty('userId');

    const got = await h.app.inject({ url: `/v1/orgs/${owner.orgId}/people/${person.id}`, headers: owner.headers });
    expect(got.statusCode).toBe(200);
    expect(got.json()).toEqual(person);

    const patched = await h.app.inject({
      method: 'PATCH',
      url: `/v1/orgs/${owner.orgId}/people/${person.id}`,
      headers: owner.headers,
      payload: { status: 'active', phone: '555 0199' },
    });
    expect(patched.statusCode).toBe(200);
    expect(patched.json()).toMatchObject({ status: 'active', phone: '555 0199', firstName: 'Lee', notes: 'Bad knee' });

    // Leaving status out must not reset it to the create-time default.
    const renamed = await h.app.inject({
      method: 'PATCH',
      url: `/v1/orgs/${owner.orgId}/people/${person.id}`,
      headers: owner.headers,
      payload: { firstName: 'Leigh' },
    });
    expect(renamed.json()).toMatchObject({ firstName: 'Leigh', status: 'active' });

    expect(await eventsOf(owner.orgId, 'person.created')).toEqual([{ personId: person.id, status: 'lead' }]);
    expect(await eventsOf(owner.orgId, 'person.updated')).toEqual([
      { personId: person.id, status: 'active' },
      { personId: person.id, status: 'active' },
    ]);
  });

  it('searches by name or email, filters by status, sorts and pages', async () => {
    const owner = await registerOwner(h);
    await createPerson(owner, { firstName: 'Zed', lastName: 'Adams', email: `zed-${unique()}@example.com`, status: 'active' });
    await createPerson(owner, { firstName: 'Amy', lastName: 'Adams', status: 'active' });
    await createPerson(owner, { firstName: 'Bo', lastName: 'Young', email: `SQUATS-${unique()}@example.com` });
    await createPerson(owner, { firstName: '100%', lastName: 'Effort' });

    const list = async (query: string) => {
      const res = await h.app.inject({ url: `/v1/orgs/${owner.orgId}/people${query}`, headers: owner.headers });
      expect(res.statusCode).toBe(200);
      return res.json().map((p: { firstName: string; lastName: string }) => `${p.firstName} ${p.lastName}`);
    };

    expect(await list('')).toEqual(['Amy Adams', 'Zed Adams', '100% Effort', 'Bo Young']);
    expect(await list('?q=ADAMS')).toEqual(['Amy Adams', 'Zed Adams']);
    expect(await list('?q=zed')).toEqual(['Zed Adams']);
    expect(await list('?q=squats-')).toEqual(['Bo Young']);
    expect(await list('?q=amy%20ad')).toEqual(['Amy Adams']);
    // Wildcards in the search text are literal.
    expect(await list('?q=%25')).toEqual(['100% Effort']);
    expect(await list('?q=_')).toEqual([]);
    expect(await list('?status=lead')).toEqual(['100% Effort', 'Bo Young']);
    expect(await list('?status=active&q=amy')).toEqual(['Amy Adams']);
    expect(await list('?limit=2&offset=1')).toEqual(['Zed Adams', '100% Effort']);

    const bad = await h.app.inject({ url: `/v1/orgs/${owner.orgId}/people?limit=0`, headers: owner.headers });
    expect(bad.statusCode).toBe(400);
  });

  it('lets a coach read but not create, and front desk create', async () => {
    const owner = await registerOwner(h);
    const coach = await addStaff(h, owner, 'Coach');
    const desk = await addStaff(h, owner, 'Front desk');
    const person = await createPerson(desk, { firstName: 'Dee', lastName: 'Desk' });

    const read = await h.app.inject({ url: `/v1/orgs/${owner.orgId}/people/${person.id}`, headers: coach.headers });
    expect(read.statusCode).toBe(200);
    const list = await h.app.inject({ url: `/v1/orgs/${owner.orgId}/people`, headers: coach.headers });
    expect(list.json()).toHaveLength(1);

    const create = await h.app.inject({
      method: 'POST',
      url: `/v1/orgs/${owner.orgId}/people`,
      headers: coach.headers,
      payload: { firstName: 'No', lastName: 'Way' },
    });
    expect(create.statusCode).toBe(403);
    const patch = await h.app.inject({
      method: 'PATCH',
      url: `/v1/orgs/${owner.orgId}/people/${person.id}`,
      headers: coach.headers,
      payload: { firstName: 'Nope' },
    });
    expect(patch.statusCode).toBe(403);

    const anonymous = await h.app.inject({ url: `/v1/orgs/${owner.orgId}/people` });
    expect(anonymous.statusCode).toBe(401);
  });

  it("hides one gym's people from another gym", async () => {
    const a = await registerOwner(h, 'Gym A');
    const b = await registerOwner(h, 'Gym B');
    const person = await createPerson(a, { firstName: 'Ann', lastName: 'Only' });

    // B's owner using B's org id with A's person id.
    for (const [method, payload] of [['GET', undefined], ['PATCH', { firstName: 'Hacked' }]] as const) {
      const res = await h.app.inject({ method, url: `/v1/orgs/${b.orgId}/people/${person.id}`, headers: b.headers, payload });
      expect(res.statusCode).toBe(404);
    }
    const signatures = await h.app.inject({ url: `/v1/orgs/${b.orgId}/people/${person.id}/signatures`, headers: b.headers });
    expect(signatures.statusCode).toBe(404);
    // B's owner addressing A's org directly.
    const direct = await h.app.inject({ url: `/v1/orgs/${a.orgId}/people/${person.id}`, headers: b.headers });
    expect(direct.statusCode).toBe(404);
    const list = await h.app.inject({ url: `/v1/orgs/${b.orgId}/people`, headers: b.headers });
    expect(list.json()).toEqual([]);

    const unchanged = await h.app.inject({ url: `/v1/orgs/${a.orgId}/people/${person.id}`, headers: a.headers });
    expect(unchanged.json().firstName).toBe('Ann');
  });

  it('rejects a duplicate email within a gym but allows it across gyms', async () => {
    const a = await registerOwner(h);
    const b = await registerOwner(h);
    const email = `dup-${unique()}@example.com`;
    await createPerson(a, { firstName: 'First', lastName: 'One', email });
    const other = await createPerson(a, { firstName: 'Second', lastName: 'One' });

    const dup = await h.app.inject({
      method: 'POST',
      url: `/v1/orgs/${a.orgId}/people`,
      headers: a.headers,
      payload: { firstName: 'Copy', lastName: 'Cat', email: email.toUpperCase() },
    });
    expect(dup.statusCode).toBe(409);
    expect(dup.json().error.code).toBe('conflict');

    const viaPatch = await h.app.inject({ method: 'PATCH', url: `/v1/orgs/${a.orgId}/people/${other.id}`, headers: a.headers, payload: { email } });
    expect(viaPatch.statusCode).toBe(409);

    await createPerson(b, { firstName: 'Same', lastName: 'Email', email });
  });
});

describe('public join', () => {
  const join = (slug: string, payload: Record<string, unknown>) => h.app.inject({ method: 'POST', url: `/v1/public/orgs/${slug}/join`, payload });

  it('shows a gym by slug', async () => {
    const owner = await registerOwner(h, 'Slug Gym');
    const res = await h.app.inject({ url: `/v1/public/orgs/${owner.slug}` });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ id: owner.orgId, name: 'Slug Gym', slug: owner.slug });
    const missing = await h.app.inject({ url: '/v1/public/orgs/no-such-gym-anywhere' });
    expect(missing.statusCode).toBe(404);
  });

  it('creates an account and a lead profile, and signs the member in', async () => {
    const owner = await registerOwner(h, 'Join Gym');
    const email = `new-${unique()}@example.com`;
    const res = await join(owner.slug, { email, password: 'a long new password', firstName: 'Nia', lastName: 'New' });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.user).toMatchObject({ email, name: 'Nia New' });
    expect(body.memberships).toEqual([]);
    expect(body.memberOf).toEqual([{ orgId: owner.orgId, orgName: 'Join Gym', orgSlug: owner.slug, personId: expect.any(String), timezone: 'UTC' }]);

    const headers = { authorization: `Bearer ${body.token}` };
    const profile = await h.app.inject({ url: `/v1/my/orgs/${owner.orgId}/profile`, headers });
    expect(profile.statusCode).toBe(200);
    expect(profile.json()).toEqual({
      person: expect.objectContaining({ id: body.memberOf[0].personId, firstName: 'Nia', lastName: 'New', email, status: 'lead', hasAccount: true }),
      org: { id: owner.orgId, name: 'Join Gym', slug: owner.slug },
    });

    expect(await eventsOf(owner.orgId, 'person.created')).toEqual([{ personId: body.memberOf[0].personId, status: 'lead' }]);

    const login = await h.app.inject({ method: 'POST', url: '/v1/auth/login', payload: { email, password: 'a long new password' } });
    expect(login.statusCode).toBe(200);

    // Joining again with the same account signs in without making a second profile.
    const again = await join(owner.slug, { email, password: 'a long new password', firstName: 'Nia', lastName: 'New' });
    expect(again.statusCode).toBe(201);
    expect(again.json().memberOf).toEqual(body.memberOf);
    const staffView = await h.app.inject({ url: `/v1/orgs/${owner.orgId}/people`, headers: owner.headers });
    expect(staffView.json()).toHaveLength(1);

    const unknownGym = await join('no-such-gym-anywhere', { email: `x-${unique()}@example.com`, password: 'a long new password', firstName: 'X', lastName: 'Y' });
    expect(unknownGym.statusCode).toBe(404);
  });

  it('links a profile staff created first only with a staff-issued invite code', async () => {
    const owner = await registerOwner(h);
    const email = `walkin-${unique()}@example.com`;
    const person = await createPerson(owner, { firstName: 'Wally', lastName: 'Walkin', email, status: 'active' });

    const details = { email: email.toUpperCase(), password: 'a long new password', firstName: 'Wally', lastName: 'W' };
    // Knowing the email is not enough to take over the profile.
    expect((await join(owner.slug, details)).statusCode).toBe(409);
    expect((await join(owner.slug, { ...details, inviteCode: 'guess' })).statusCode).toBe(409);

    const invite = await h.app.inject({ method: 'POST', url: `/v1/orgs/${owner.orgId}/people/${person.id}/invite`, headers: owner.headers });
    expect(invite.statusCode).toBe(201);
    const res = await join(owner.slug, { ...details, inviteCode: invite.json().code });
    expect(res.statusCode).toBe(201);
    expect(res.json().memberOf[0].personId).toBe(person.id);
    // The code is spent, and a profile with an account cannot be invited again.
    const again = await h.app.inject({ method: 'POST', url: `/v1/orgs/${owner.orgId}/people/${person.id}/invite`, headers: owner.headers });
    expect(again.statusCode).toBe(409);

    const people = (await h.app.inject({ url: `/v1/orgs/${owner.orgId}/people`, headers: owner.headers })).json();
    expect(people).toHaveLength(1);
    // The staff-entered record is kept as it was, now with an account.
    expect(people[0]).toMatchObject({ id: person.id, lastName: 'Walkin', status: 'active', hasAccount: true });
    expect(await eventsOf(owner.orgId, 'person.created')).toHaveLength(1);
  });

  it('ends an invite sent to an address that was then corrected', async () => {
    const owner = await registerOwner(h);
    const [wrong, right] = [`typo-${unique()}@example.com`, `right-${unique()}@example.com`];
    const person = await createPerson(owner, { firstName: 'Tina', lastName: 'Typo', email: wrong });
    const at = `/v1/orgs/${owner.orgId}/people/${person.id}`;
    const { code } = (await h.app.inject({ method: 'POST', url: `${at}/invite`, headers: owner.headers })).json();
    await h.app.inject({ method: 'PATCH', url: at, headers: owner.headers, payload: { email: right } });
    // Whoever reads the wrong mailbox has the code, and the profile may tell them the rest.
    const claim = await join(owner.slug, { email: right, password: 'a long new password', firstName: 'Tina', lastName: 'Typo', inviteCode: code });
    expect(claim.statusCode).toBe(409);
  });

  it('makes one account and one profile of a sign-up sent twice at once', async () => {
    const owner = await registerOwner(h);
    const details = { email: `twice-${unique()}@example.com`, password: 'a long new password', firstName: 'Tess', lastName: 'Twice' };
    const codes = (await Promise.all([join(owner.slug, details), join(owner.slug, details)])).map((r) => r.statusCode).sort();
    expect(codes[0]).toBe(201);
    expect([201, 409]).toContain(codes[1]);
    // Whoever was refused gets in by trying again.
    expect((await join(owner.slug, details)).statusCode).toBe(201);
    expect(await eventsOf(owner.orgId, 'person.created')).toHaveLength(1);
  });

  it('cannot invite someone without an address, or from another gym', async () => {
    const [owner, other] = [await registerOwner(h), await registerOwner(h)];
    const person = await createPerson(owner, { firstName: 'Nora', lastName: 'Nomail' });
    const invite = (actor: Actor) => h.app.inject({ method: 'POST', url: `/v1/orgs/${actor.orgId}/people/${person.id}/invite`, headers: actor.headers });
    expect((await invite(owner)).json().error.message).toBe('Add an email address to this profile first');
    expect((await invite(other)).statusCode).toBe(404);
  });

  it('requires the right password to join with an existing account', async () => {
    const gymA = await registerOwner(h);
    const gymB = await registerOwner(h);
    const member = await addMemberWithAccount(h, gymA.orgId);

    const wrong = await join(gymB.slug, { email: member.email, password: 'not the right password', firstName: 'Mia', lastName: 'Member' });
    expect(wrong.statusCode).toBe(401);
    expect(wrong.json().error.message).toBe('Incorrect email or password');
    expect((await h.app.inject({ url: `/v1/orgs/${gymB.orgId}/people`, headers: gymB.headers })).json()).toEqual([]);

    const right = await join(gymB.slug, { email: member.email, password: 'member long password', firstName: 'Mia', lastName: 'Member' });
    expect(right.statusCode).toBe(201);
    expect(right.json().user.id).toBe(member.userId);
    expect(right.json().memberOf.map((m: { orgId: string }) => m.orgId).sort()).toEqual([gymA.orgId, gymB.orgId].sort());

    // An account with no password (staff added before invites existed) cannot be claimed through join.
    const staffEmail = `nopass-${unique()}@example.com`;
    await h.db.pool.query("insert into users (email, name) values ($1, 'No Pass')", [staffEmail]);
    const claim = await join(gymB.slug, { email: staffEmail, password: 'any long password', firstName: 'No', lastName: 'Pass' });
    expect(claim.statusCode).toBe(401);
  });
});

describe('my profile', () => {
  it('lets a member edit their own name and phone only', async () => {
    const owner = await registerOwner(h);
    const member = await addMemberWithAccount(h, owner.orgId);

    const res = await h.app.inject({
      method: 'PATCH',
      url: `/v1/my/orgs/${owner.orgId}/profile`,
      headers: member.headers,
      payload: { firstName: 'Maria', phone: '555 0123', status: 'inactive', notes: 'vip', email: 'other@example.com' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().person).toMatchObject({ id: member.personId, firstName: 'Maria', lastName: 'Member', phone: '555 0123', status: 'active', email: member.email });
    expect(res.json().person).not.toHaveProperty('notes');
    expect(res.json().person).not.toHaveProperty('userId');
  });

  it('returns 404 for a gym the user is not a member of, including for staff', async () => {
    const owner = await registerOwner(h);
    const other = await registerOwner(h);
    const member = await addMemberWithAccount(h, owner.orgId);

    expect((await h.app.inject({ url: `/v1/my/orgs/${other.orgId}/profile`, headers: member.headers })).statusCode).toBe(404);
    expect((await h.app.inject({ url: `/v1/my/orgs/${owner.orgId}/profile`, headers: owner.headers })).statusCode).toBe(404);
    expect((await h.app.inject({ url: `/v1/my/orgs/${owner.orgId}/profile` })).statusCode).toBe(401);
    // A member is not staff.
    expect((await h.app.inject({ url: `/v1/orgs/${owner.orgId}/people`, headers: member.headers })).statusCode).toBe(404);
  });
});
