import { describe, expect, it } from 'vitest';
import { addMemberWithAccount, addStaff, registerOwner, harnessForFile, eventsOf, orgCaller, type Actor } from '../test/harness.js';

const h = harnessForFile();

const call = orgCaller(h);

type Role = { id: string; name: string; permissions: string[] };
const rolesOf = async (actor: Actor) => Object.fromEntries(((await call(actor, 'GET', '/roles')).json() as Role[]).map((r) => [r.name, r]));

describe('gym details', () => {
  it('renames the gym, for those allowed to', async () => {
    const owner = await registerOwner(h);
    const coach = await addStaff(h, owner, 'Coach');
    expect((await call(coach, 'PATCH', '', { name: 'Mine now' })).statusCode).toBe(403);
    expect((await call(owner, 'PATCH', '', { name: 'Steel Works' })).json()).toMatchObject({ name: 'Steel Works', slug: owner.slug });
    expect((await call(coach, 'GET', '')).json().name).toBe('Steel Works');
    expect(await eventsOf(h, owner.orgId, 'org.updated')).toEqual([{ orgId: owner.orgId, name: 'Steel Works' }]);
  });

  it('has a color of its own on every page of the gym, or the default', async () => {
    const [owner, other] = [await registerOwner(h), await registerOwner(h)];
    const coach = await addStaff(h, owner, 'Coach');
    const member = await addMemberWithAccount(h, owner.orgId);
    const get = async (path: string, who?: Actor) => (await h.app.inject({ url: `/v1${path}`, headers: who?.headers ?? {} })).json();
    const shown = async () => [
      (await call(coach, 'GET', '')).json().brandColor,
      (await get('/me', coach)).memberships[0].org.brandColor,
      (await get('/me', member)).memberOf[0].brandColor,
      (await get(`/public/orgs/${owner.slug}`)).brandColor,
    ];
    expect(await shown()).toEqual([null, null, null, null]);
    expect((await call(coach, 'PATCH', '', { brandColor: '#0f766e' })).statusCode).toBe(403);
    expect((await call(owner, 'PATCH', '', { brandColor: ' #0F766E ' })).json()).toMatchObject({ name: 'Iron Works', brandColor: '#0f766e' });
    expect(await shown()).toEqual(Array(4).fill('#0f766e'));
    expect((await call(owner, 'PATCH', '', { name: 'Steel Works' })).json()).toMatchObject({ name: 'Steel Works', brandColor: '#0f766e' });
    for (const brandColor of ['', '#', '0f766e', '#0f76', '#0f766e80', 'red', 'rgb(0,0,0)', '#fff; } body { display: none', '#fff</style>', '#fff\n#000']) {
      expect((await call(owner, 'PATCH', '', { brandColor })).statusCode).toBe(400);
    }
    await expect(h.db.pool.query("update orgs set brand_color = '#fff;}' where id = $1", [owner.orgId])).rejects.toThrow('brand_color');
    expect((await call(owner, 'PATCH', '', { brandColor: '#0AF' })).json().brandColor).toBe('#0af');
    expect((await call(other, 'GET', '')).json().brandColor).toBeNull();
    expect((await call(owner, 'PATCH', '', { brandColor: null })).json().brandColor).toBeNull();
  });

  it('changes only what was sent of a location, and only its own', async () => {
    const [owner, other] = [await registerOwner(h), await registerOwner(h)];
    const { id } = (await call(owner, 'POST', '/locations', { name: 'Main', timezone: 'America/Chicago' })).json();
    expect((await call(owner, 'PATCH', `/locations/${id}`, { timezone: 'America/Denver' })).json()).toMatchObject({ name: 'Main', timezone: 'America/Denver' });
    expect((await call(owner, 'PATCH', `/locations/${id}`, { name: 'North' })).json()).toMatchObject({ name: 'North', timezone: 'America/Denver' });
    expect((await call(other, 'PATCH', `/locations/${id}`, { name: 'Taken' })).statusCode).toBe(404);
    expect(await eventsOf(h, owner.orgId, 'location.updated')).toHaveLength(2);
  });
});

describe('roles', () => {
  it('a change applies at once to whoever holds the role', async () => {
    const owner = await registerOwner(h);
    const coach = await addStaff(h, owner, 'Coach');
    const { Coach, Admin } = await rolesOf(owner);
    const url = `/roles/${Coach!.id}`;
    expect((await call(coach, 'POST', '/locations', { name: 'X', timezone: 'UTC' })).statusCode).toBe(403);
    const changed = await call(owner, 'PATCH', url, { permissions: ['location.manage', 'location.manage'] });
    expect(changed.json()).toMatchObject({ name: 'Coach', permissions: ['location.manage'] });
    expect((await call(coach, 'POST', '/locations', { name: 'X', timezone: 'UTC' })).statusCode).toBe(201);
    expect((await call(coach, 'GET', '/members')).statusCode).toBe(403);

    expect((await call(owner, 'PATCH', url, { name: 'Trainer' })).json()).toMatchObject({ name: 'Trainer', permissions: ['location.manage'] });
    expect((await call(owner, 'PATCH', url, { name: Admin!.name })).json().error.message).toBe('A role with this name already exists');
  });

  it('cannot be raised above what the person changing it holds, nor reached from another gym', async () => {
    const [owner, other] = [await registerOwner(h), await registerOwner(h)];
    const admin = await addStaff(h, owner, 'Admin');
    const { Coach, Admin, Owner } = await rolesOf(owner);
    for (const role of [Coach, Admin]) {
      expect((await call(admin, 'PATCH', `/roles/${role!.id}`, { permissions: ['payments.configure'] })).statusCode).toBe(403);
    }
    expect((await call(owner, 'DELETE', `/roles/${Owner!.id}`)).statusCode).toBe(403);
    expect((await call(other, 'PATCH', `/roles/${Coach!.id}`, { name: 'Theirs' })).statusCode).toBe(404);
    expect((await call(other, 'DELETE', `/roles/${Coach!.id}`)).statusCode).toBe(404);
    expect((await rolesOf(owner)).Coach).toEqual(Coach);
  });
});

describe('changing someone’s role', () => {
  it('takes effect at once and is announced', async () => {
    const owner = await registerOwner(h);
    const sam = await addStaff(h, owner, 'Coach');
    const roles = await rolesOf(owner);
    const change = (actor: Actor, userId: string, role: string) => call(actor, 'PATCH', `/members/${userId}`, { roleId: roles[role]!.id });
    expect((await change(sam, sam.userId, 'Admin')).statusCode).toBe(403);
    expect((await change(owner, sam.userId, 'Admin')).json()).toMatchObject({ user: { id: sam.userId, name: 'Sam Staff' }, roleId: roles.Admin!.id });
    expect((await call(sam, 'POST', '/locations', { name: 'X', timezone: 'UTC' })).statusCode).toBe(201);
    expect(await eventsOf(h, owner.orgId, 'member.role_changed')).toEqual([{ userId: sam.userId, roleId: roles.Admin!.id }]);
    // An admin may manage people, but not the owner.
    const demoted = await change(sam, owner.userId, 'Coach');
    expect(demoted.statusCode).toBe(403);
    expect(demoted.json().error.message).toBe('Only an owner can change an owner');
  });

  it('works only on this gym’s staff and with this gym’s roles', async () => {
    const [owner, other] = [await registerOwner(h), await registerOwner(h)];
    const sam = await addStaff(h, owner, 'Coach');
    const member = await addMemberWithAccount(h, owner.orgId);
    const [roles, theirs] = [await rolesOf(owner), await rolesOf(other)];
    expect((await call(owner, 'PATCH', `/members/${sam.userId}`, { roleId: theirs.Coach!.id })).statusCode).toBe(400);
    for (const userId of [other.userId, member.userId]) {
      expect((await call(owner, 'PATCH', `/members/${userId}`, { roleId: roles.Coach!.id })).statusCode).toBe(404);
    }
  });

  it('two owners who demote each other at the same moment leave one', async () => {
    const owner = await registerOwner(h);
    const second = await addStaff(h, owner, 'Admin');
    const roles = await rolesOf(owner);
    expect((await call(owner, 'PATCH', `/members/${second.userId}`, { roleId: roles.Owner!.id })).statusCode).toBe(200);
    const both = await Promise.all([
      call(owner, 'PATCH', `/members/${second.userId}`, { roleId: roles.Coach!.id }),
      call(second, 'PATCH', `/members/${owner.userId}`, { roleId: roles.Coach!.id }),
    ]);
    const codes = both.map((r) => r.statusCode).sort();
    expect(codes[0]).toBe(200);
    // Refused as the last owner, or no longer an owner by the time it was looked at.
    expect([403, 409]).toContain(codes[1]);
    const { rows } = await h.db.pool.query('select count(*)::int as n from org_members m join roles r on r.id = m.role_id where m.org_id = $1 and r.is_owner', [owner.orgId]);
    expect(rows).toEqual([{ n: 1 }]);
  });
});

describe('a colleague who can do more', () => {
  it('cannot be demoted, taken off the staff or have their role cut down by someone who can do less', async () => {
    const owner = await registerOwner(h);
    const role = async (name: string, permissions: string[]) => (await call(owner, 'POST', '/roles', { name, permissions })).json().id as string;
    await role('Lead', ['member.read', 'member.manage', 'role.manage', 'attendance.manage']);
    const treasurer = await role('Treasurer', ['member.read', 'billing.manage']);
    const helper = await role('Helper', ['member.read', 'attendance.manage']);
    const [lena, tom, holly] = [await addStaff(h, owner, 'Lead'), await addStaff(h, owner, 'Treasurer'), await addStaff(h, owner, 'Helper')];
    const answer = async (method: 'PATCH' | 'DELETE', path: string, payload?: object) => {
      const res = await call(lena, method, path, payload);
      return [res.statusCode, res.body ? res.json().error?.message : undefined];
    };

    const person = 'You cannot change or remove someone who has permissions you do not hold';
    expect(await answer('PATCH', `/members/${tom.userId}`, { roleId: helper })).toEqual([403, person]);
    expect(await answer('DELETE', `/members/${tom.userId}`)).toEqual([403, person]);
    for (const change of [{ permissions: [] }, { permissions: ['member.read'] }, { name: 'Nobody' }]) {
      expect(await answer('PATCH', `/roles/${treasurer}`, change)).toEqual([403, 'You cannot change a role that has permissions you do not hold']);
    }
    expect((await rolesOf(owner)).Treasurer!.permissions).toEqual(['member.read', 'billing.manage']);

    // Whoever can do no more than they can is theirs to manage: an equal, someone with less, and themselves.
    const equal = await addStaff(h, owner, 'Lead');
    expect(await answer('PATCH', `/roles/${helper}`, { permissions: ['member.read'] })).toEqual([200, undefined]);
    expect(await answer('PATCH', `/members/${equal.userId}`, { roleId: helper })).toEqual([200, undefined]);
    expect(await answer('DELETE', `/members/${holly.userId}`)).toEqual([204, undefined]);
    expect(await answer('PATCH', `/members/${lena.userId}`, { roleId: helper })).toEqual([200, undefined]);
    expect((await call(owner, 'DELETE', `/members/${tom.userId}`)).statusCode).toBe(204);
  });
});

describe('taking someone off the staff', () => {
  const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString();

  it('ends their access at once and keeps what they did', async () => {
    const owner = await registerOwner(h);
    const sam = await addStaff(h, owner, 'Coach');
    const { id: locationId } = (await call(owner, 'POST', '/locations', { name: 'Main', timezone: 'UTC' })).json();
    const planned = (
      await call(owner, 'POST', '/class-sessions', { locationId, name: 'WOD', startsAt: day(2), durationMinutes: 60, capacity: 5, coachUserId: sam.userId })
    ).json();
    const taught = (await call(owner, 'POST', '/class-sessions', { locationId, name: 'Past', startsAt: day(3), durationMinutes: 60, capacity: 5, coachUserId: sam.userId })).json();
    await h.db.pool.query("update class_sessions set starts_at = now() - interval '2 days', ends_at = now() - interval '47 hours' where id = $1", [taught.id]);
    expect((await call(owner, 'POST', `/coaches/${sam.userId}/private/rates`, { role: 'lead', basis: 'class', amount: 3000, effectiveFrom: day(-9).slice(0, 10) })).statusCode).toBeLessThan(300);
    const lead = (await call(owner, 'POST', '/people', { firstName: 'Lee', lastName: 'Lead', status: 'lead' })).json();
    expect((await call(owner, 'PATCH', `/people/${lead.id}/lead`, { ownerUserId: sam.userId })).statusCode).toBe(200);
    expect((await call(owner, 'PATCH', '/lead-settings', { notifyUserIds: [owner.userId, sam.userId] })).json().notifyUserIds).toEqual([owner.userId, sam.userId]);

    expect((await call(sam, 'DELETE', `/members/${owner.userId}`)).statusCode).toBe(403);
    expect((await call(owner, 'DELETE', `/members/${sam.userId}`)).statusCode).toBe(204);
    expect((await call(sam, 'GET', '')).statusCode).toBe(404);
    expect((await h.app.inject({ url: '/v1/me', headers: sam.headers })).json().memberships).toEqual([]);
    expect((await call(owner, 'DELETE', `/members/${sam.userId}`)).statusCode).toBe(404);
    expect(await eventsOf(h, owner.orgId, 'member.removed')).toEqual([{ userId: sam.userId }]);

    const session = async (id: string) => (await call(owner, 'GET', `/class-sessions/${id}`)).json();
    expect((await session(planned.id)).coachIssues).toMatchObject([{ userId: sam.userId, kind: 'inactive' }]);
    expect((await session(taught.id)).coaches).toMatchObject([{ userId: sam.userId, name: 'Sam Staff' }]);
    expect((await call(owner, 'GET', `/coaches/${sam.userId}/private`)).json().rates).toMatchObject([{ amount: 3000 }]);
    expect((await call(owner, 'GET', '/lead-settings')).json().notifyUserIds).toEqual([owner.userId]);
    expect((await call(owner, 'GET', '/leads')).json()).toMatchObject([{ owner: null }]);
  });

  it('leaves a member their membership, and never takes the last owner', async () => {
    const [owner, other] = [await registerOwner(h), await registerOwner(h)];
    const admin = await addStaff(h, owner, 'Admin');
    const refusal = async (actor: Actor, userId: string) => {
      const res = await call(actor, 'DELETE', `/members/${userId}`);
      return [res.statusCode, res.json().error.message];
    };
    expect(await refusal(admin, owner.userId)).toEqual([403, 'Only an owner can change an owner']);
    expect(await refusal(owner, owner.userId)).toEqual([409, 'An organization must keep at least one owner']);
    expect(await refusal(owner, other.userId)).toEqual([404, 'Member not found']);
    // Leaving on one's own is the same thing.
    expect((await call(admin, 'DELETE', `/members/${admin.userId}`)).statusCode).toBe(204);
    expect((await call(admin, 'GET', '')).statusCode).toBe(404);
  });
});
