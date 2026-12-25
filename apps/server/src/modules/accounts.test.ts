import { FakeEmailProvider } from '@openjim/provider-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../config.js';
import { addMemberWithAccount, addStaff, registerOwner, startHarness, unique, type Actor, type Harness } from '../test/harness.js';
import { passwordResetLink } from './accounts.service.js';
import { SKIP } from './messaging/messenger.js';

/** An email account a gym connects for itself. */
class OwnEmail extends FakeEmailProvider {
  override readonly id = 'own-email';
}

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
});
afterAll(() => h.close());

type Who = { headers: { authorization: string } };
const call = (actor: Who | undefined, method: string, path: string, payload?: object, on = h) =>
  on.app.inject({ method: method as 'GET', url: `/v1${path}`, ...(actor ? { headers: actor.headers } : {}), ...(payload ? { payload } : {}) });
const rows = async (sql: string, params: unknown[]) => (await h.db.pool.query(sql, params)).rows;

/** Account messages of every test run share one queue, so keep going until it is empty. */
async function deliverAccountMail(on = h) {
  while ((await on.deliverMessages(null)) > 0);
}
const mailTo = (address: string, subject: string, on = h) => on.email.sent.filter((s) => s.input.to.address === address && s.input.subject.includes(subject));
/** The link in the latest matching email, read the way its recipient would. */
function linkIn(address: string, subject: string): URL {
  const mail = mailTo(address, subject).at(-1);
  expect(mail, `an email "${subject}" to ${address}`).toBeDefined();
  return new URL(/https?:\/\/\S+token=\S+/.exec(mail!.input.text)![0]);
}
const tokenOf = (url: URL | string) => new URL(url).searchParams.get('token')!;

async function roleId(owner: Actor, name: string): Promise<string> {
  const roles = (await call(owner, 'GET', `/orgs/${owner.orgId}/roles`)).json() as Array<{ id: string; name: string }>;
  return roles.find((r) => r.name === name)!.id;
}
const invite = async (owner: Actor, email: string, role = 'Coach') =>
  call(owner, 'POST', `/orgs/${owner.orgId}/invites`, { email, name: 'Casey Coach', roleId: await roleId(owner, role) });
const accept = (token: string, password: string, extra: object = {}) => call(undefined, 'POST', '/public/invites/accept', { token, password, ...extra });
const login = (email: string, password: string) => call(undefined, 'POST', '/auth/login', { email, password });
const NEW_PASSWORD = 'a brand new password';

describe('staff invites', () => {
  it('brings a new coach in through the emailed link', async () => {
    const owner = await registerOwner(h);
    const email = `casey-${unique()}@example.com`;
    const issued = await invite(owner, email.replace('casey', 'Casey'));
    expect(issued.statusCode).toBe(201);
    expect(issued.json()).toMatchObject({ invite: { email, name: 'Casey Coach' }, emailed: { sent: true, detail: null } });
    expect(await rows('select 1 from users where email = $1', [email])).toEqual([]);

    await h.deliverMessages(owner.orgId);
    const link = linkIn(email, 'Join Iron Works');
    expect(link.href).toBe(issued.json().url);
    expect(link.origin + link.pathname).toBe('http://localhost:3000/invite');
    expect(mailTo(email, 'Join')[0]!.input.text).toContain('Olive Owner has added you to the staff of Iron Works as Coach');

    const token = tokenOf(link);
    const lookup = await call(undefined, 'POST', '/public/invites/lookup', { token });
    expect(lookup.json()).toEqual({ orgName: 'Iron Works', roleName: 'Coach', email, name: 'Casey Coach', hasAccount: false });
    expect((await accept(token, 'short')).statusCode).toBe(400);

    const accepted = await accept(token, NEW_PASSWORD, { name: 'Casey C.' });
    expect(accepted.statusCode).toBe(200);
    expect(accepted.json()).toMatchObject({ user: { email, name: 'Casey C.' }, memberships: [{ org: { id: owner.orgId }, role: { name: 'Coach' } }] });
    const coach = { headers: { authorization: `Bearer ${accepted.json().token}` } };
    expect((await call(coach, 'GET', `/orgs/${owner.orgId}/members`)).statusCode).toBe(200);
    // The invite was also shown to the person who sent it, so accepting it does not prove the address.
    expect((await call(coach, 'GET', '/me')).json().emailVerified).toBe(false);
    const added = await rows("select payload from outbox_events where org_id = $1 and type = 'member.added'", [owner.orgId]);
    expect(added).toEqual([{ payload: { userId: accepted.json().user.id, roleId: await roleId(owner, 'Coach') } }]);

    // Used up, gone from the list, and the person cannot be invited again.
    expect((await accept(token, NEW_PASSWORD)).statusCode).toBe(404);
    expect((await call(undefined, 'POST', '/public/invites/lookup', { token })).statusCode).toBe(404);
    expect((await call(owner, 'GET', `/orgs/${owner.orgId}/invites`)).json()).toEqual([]);
    expect((await invite(owner, email)).statusCode).toBe(409);
  });

  it('needs the password of an account that already exists', async () => {
    const owner = await registerOwner(h);
    // Someone may have registered a coach's address before the gym invited it.
    const existing = await registerOwner(h, 'Elsewhere');
    const token = tokenOf((await invite(owner, existing.email)).json().url);
    expect((await call(undefined, 'POST', '/public/invites/lookup', { token })).json().hasAccount).toBe(true);
    expect((await accept(token, 'not their password')).statusCode).toBe(401);
    expect(await rows('select 1 from org_members where org_id = $1 and user_id = $2', [owner.orgId, existing.userId])).toEqual([]);
    const right = await accept(token, 'correct horse battery');
    expect(right.statusCode).toBe(200);
    expect(right.json().user.id).toBe(existing.userId);
    expect(right.json().memberships).toHaveLength(2);
  });

  it('lets only one of two simultaneous accepts through', async () => {
    const owner = await registerOwner(h);
    const email = `twice-${unique()}@example.com`;
    const token = tokenOf((await invite(owner, email)).json().url);
    const both = await Promise.all([accept(token, NEW_PASSWORD), accept(token, 'another new password')]);
    const codes = both.map((r) => r.statusCode).sort();
    expect(codes[0]).toBe(200);
    // Which refusal the other gets depends on how far it had come.
    expect([401, 404, 409]).toContain(codes[1]);
    expect(await rows('select m.role_id from org_members m join users u on u.id = m.user_id where u.email = $1', [email])).toHaveLength(1);
    expect(await rows("select 1 from outbox_events where org_id = $1 and type = 'member.added'", [owner.orgId])).toHaveLength(1);
  });

  it('never sets the password of an account another gym has given access', async () => {
    const [gymA, gymB] = [await registerOwner(h), await registerOwner(h)];
    // As the old add-staff route left them: access, but no password.
    const passwordless = async (orgId?: string) => {
      const email = `old-${unique()}@example.com`;
      const [user] = await rows("insert into users (email, name) values ($1, 'Old Staff') returning id", [email]);
      if (orgId) await rows('insert into org_members (org_id, user_id, role_id) values ($1, $2, $3)', [orgId, user.id, await roleId(gymA, 'Coach')]);
      return { email, id: user.id as string };
    };
    const relied = await passwordless(gymA.orgId);
    const token = tokenOf((await invite(gymB, relied.email)).json().url);
    const refused = await accept(token, NEW_PASSWORD);
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error.message).toContain('Forgot password');
    expect(await rows('select password_hash from users where id = $1', [relied.id])).toEqual([{ password_hash: null }]);

    // Whoever reads that mailbox can choose a password, and the same invite then works with it.
    await call(undefined, 'POST', '/auth/forgot-password', { email: relied.email });
    await deliverAccountMail();
    const reset = { token: tokenOf(linkIn(relied.email, 'Reset your password')), password: 'chosen by its owner' };
    expect((await call(undefined, 'POST', '/auth/reset-password', reset)).statusCode).toBe(200);
    expect((await accept(token, 'chosen by its owner')).json().memberships).toHaveLength(2);

    const unused = await passwordless();
    expect((await accept(tokenOf((await invite(gymB, unused.email)).json().url), NEW_PASSWORD)).json().user.id).toBe(unused.id);
  });

  it('can be replaced, sent again, withdrawn and left to expire, by people who may grant the role', async () => {
    const owner = await registerOwner(h);
    const admin = await addStaff(h, owner, 'Admin');
    const path = `/orgs/${owner.orgId}/invites`;
    const email = `many-${unique()}@example.com`;
    const alive = async (url: string) => (await call(undefined, 'POST', '/public/invites/lookup', { token: tokenOf(url) })).statusCode === 200;

    expect((await call(await addStaff(h, owner, 'Coach'), 'GET', path)).statusCode).toBe(403);
    expect((await invite(admin, email, 'Owner')).statusCode).toBe(403);
    const first = (await invite(owner, email)).json();
    const second = (await invite(owner, email, 'Owner')).json();
    expect((await call(owner, 'GET', path)).json()).toEqual([second.invite]);
    expect(await alive(first.url)).toBe(false);

    const resend = (who: Actor) => call(who, 'POST', `${path}/${second.invite.id}/resend`);
    expect((await resend(admin)).statusCode).toBe(403);
    await rows("update staff_invites set expires_at = now() - interval '1 minute' where id = $1", [second.invite.id]);
    expect(await alive(second.url)).toBe(false);
    const third = (await resend(owner)).json();
    expect(await alive(third.url)).toBe(true);
    await h.deliverMessages(owner.orgId);
    // All three went out together, in no particular order.
    expect(mailTo(email, 'Join').filter((s) => s.input.text.includes(third.url))).toHaveLength(1);

    const stranger = await registerOwner(h);
    expect((await call(stranger, 'DELETE', `/orgs/${stranger.orgId}/invites/${second.invite.id}`)).statusCode).toBe(404);
    expect((await call(owner, 'DELETE', `${path}/${second.invite.id}`)).statusCode).toBe(204);
    expect(await alive(third.url)).toBe(false);

    // Deleting a role takes the invites to it along.
    const role = (await call(owner, 'POST', `/orgs/${owner.orgId}/roles`, { name: 'Temp', permissions: [] })).json();
    const temp = (await call(owner, 'POST', path, { email, name: 'T', roleId: role.id })).json();
    expect((await call(owner, 'DELETE', `/orgs/${owner.orgId}/roles/${role.id}`)).statusCode).toBe(204);
    expect((await accept(tokenOf(temp.url), NEW_PASSWORD)).statusCode).toBe(404);
  });
});

describe('an invite to become an owner', () => {
  it('goes through the server’s sender, but is only shown when the gym has an email account of its own', async () => {
    const own = new OwnEmail();
    const server = await startHarness({ sameDatabaseAs: h, messagingProviders: [own] });
    try {
      const owner = await registerOwner(server);
      const path = `/orgs/${owner.orgId}/invites`;
      const send = async (role: string, email = `partner-${unique()}@example.com`) =>
        (await call(owner, 'POST', path, { email, name: 'Pat Partner', roleId: await roleId(owner, role) }, server)).json();
      expect((await send('Owner')).emailed).toEqual({ sent: true, detail: null });

      await rows("insert into org_messaging_settings (org_id, email_provider, email_from) values ($1, 'own-email', 'hi@gym.example')", [owner.orgId]);
      const refused = { sent: false, detail: expect.stringContaining('own email account') };
      const shown = await send('Owner');
      expect(shown.emailed).toEqual(refused);
      const again = (await call(owner, 'POST', `${path}/${shown.invite.id}/resend`, undefined, server)).json();
      expect(again.emailed).toEqual(refused);
      expect(await rows('select 1 from messages where recipient = $1', [shown.invite.email])).toEqual([]);
      expect((await accept(tokenOf(again.url), NEW_PASSWORD)).json().memberships[0].role.isOwner).toBe(true);
      expect((await send('Admin')).emailed).toEqual({ sent: true, detail: null });
    } finally {
      await server.close();
    }
  });
});

describe('invites of someone who may no longer invite', () => {
  const alive = async (url: string) => (await call(undefined, 'POST', '/public/invites/lookup', { token: tokenOf(url) })).statusCode === 200;
  const address = () => `later-${unique()}@example.com`;

  it('end with their place on the staff, so the link they were shown is no way back in', async () => {
    const owner = await registerOwner(h);
    const admin = await addStaff(h, owner, 'Admin');
    const theirs = (await invite(admin, address(), 'Admin')).json();
    const owners = (await invite(owner, address())).json();
    // Sent again by someone else, it is that person's.
    const taken = (await invite(admin, address())).json();
    const resent = (await call(owner, 'POST', `/orgs/${owner.orgId}/invites/${taken.invite.id}/resend`)).json();
    expect((await call(owner, 'DELETE', `/orgs/${owner.orgId}/members/${admin.userId}`)).statusCode).toBe(204);
    expect((await accept(tokenOf(theirs.url), NEW_PASSWORD)).statusCode).toBe(404);
    expect([await alive(owners.url), await alive(resent.url)]).toEqual([true, true]);
  });

  it('end when their role changes to one that could not have sent them', async () => {
    const owner = await registerOwner(h);
    const [demoted, trimmed] = [await addStaff(h, owner, 'Admin'), await addStaff(h, owner, 'Admin')];
    const first = (await invite(demoted, address())).json();
    await call(owner, 'PATCH', `/orgs/${owner.orgId}/members/${demoted.userId}`, { roleId: await roleId(owner, 'Coach') });
    expect(await alive(first.url)).toBe(false);

    const [asAdmin, asCoach] = [(await invite(trimmed, address(), 'Admin')).json(), (await invite(trimmed, address())).json()];
    const permissions = ['member.manage', 'member.read', 'people.read', 'attendance.manage', 'workout.manage', 'result.manage', 'report.read'];
    const less = (await call(owner, 'POST', `/orgs/${owner.orgId}/roles`, { name: 'Head coach', permissions: [...permissions, 'org.update'] })).json();
    await call(owner, 'PATCH', `/orgs/${owner.orgId}/members/${trimmed.userId}`, { roleId: less.id });
    expect([await alive(asAdmin.url), await alive(asCoach.url)]).toEqual([false, true]);
    await call(owner, 'PATCH', `/orgs/${owner.orgId}/roles/${less.id}`, { permissions });
    expect(await alive(asCoach.url)).toBe(true);
    await call(owner, 'PATCH', `/orgs/${owner.orgId}/roles/${less.id}`, { permissions: ['member.read'] });
    expect(await alive(asCoach.url)).toBe(false);
  });
});

describe('password reset', () => {
  const forgot = (email: string, on = h) => call(undefined, 'POST', '/auth/forgot-password', { email }, on);
  const reset = (token: string, password: string) => call(undefined, 'POST', '/auth/reset-password', { token, password });

  it('works once, signs out every other device and confirms the address', async () => {
    const owner = await registerOwner(h);
    const nobody = `nobody-${unique()}@example.com`;
    const [known, unknown] = [await forgot(owner.email.toUpperCase()), await forgot(nobody)];
    expect([known.statusCode, known.body]).toEqual([204, '']);
    expect([unknown.statusCode, unknown.body]).toEqual([204, '']);
    await deliverAccountMail();
    const older = tokenOf(linkIn(owner.email, 'Reset your password'));
    await forgot(owner.email);
    await deliverAccountMail();
    expect(mailTo(owner.email, 'Reset your password')).toHaveLength(2);
    expect(mailTo(nobody, '')).toEqual([]);

    const link = linkIn(owner.email, 'Reset your password');
    expect(link.pathname).toBe('/reset-password');
    expect((await reset(older, NEW_PASSWORD)).statusCode).toBe(404);
    const done = await reset(tokenOf(link), NEW_PASSWORD);
    expect(done.statusCode).toBe(200);
    expect(done.json().memberships[0].org.id).toBe(owner.orgId);
    expect((await reset(tokenOf(link), 'yet another password')).statusCode).toBe(404);

    expect((await call(owner, 'GET', '/me')).statusCode).toBe(401);
    const fresh = { headers: { authorization: `Bearer ${done.json().token}` } };
    expect((await call(fresh, 'GET', '/me')).json().emailVerified).toBe(true);
    expect((await login(owner.email, 'correct horse battery')).statusCode).toBe(401);
    expect((await login(owner.email, NEW_PASSWORD)).statusCode).toBe(200);
    // Neither the link nor its token stays behind in the database.
    expect(JSON.stringify(await rows('select m.*, t.* from messages m join user_tokens t using (user_id) where m.user_id = $1', [owner.userId]))).not.toContain(tokenOf(link));
  });

  it('refuses an expired link', async () => {
    const owner = await registerOwner(h);
    await forgot(owner.email);
    await deliverAccountMail();
    await rows("update user_tokens set expires_at = now() - interval '1 second' where user_id = $1", [owner.userId]);
    expect((await reset(tokenOf(linkIn(owner.email, 'Reset')), NEW_PASSWORD)).statusCode).toBe(404);
    expect((await login(owner.email, 'correct horse battery')).statusCode).toBe(200);
  });

  it('sends at most five links an hour, whoever asks', async () => {
    const owner = await registerOwner(h);
    for (let i = 0; i < 7; i++) expect((await forgot(owner.email)).statusCode).toBe(204);
    expect(await rows("select 1 from messages where user_id = $1 and template_key = 'account.password_reset'", [owner.userId])).toHaveLength(5);
  });

  it('can start from a link the server’s administrator makes', async () => {
    const owner = await registerOwner(h);
    const deps = { db: h.db, config: loadConfig({ NODE_ENV: 'production', DATABASE_URL: h.databaseUrl, PUBLIC_WEB_URL: 'https://gym.example' }) };
    expect(await passwordResetLink(deps, `nobody-${unique()}@example.com`)).toBeUndefined();
    const link = (await passwordResetLink(deps, owner.email.toUpperCase()))!;
    expect(link).toMatch(/^https:\/\/gym\.example\/reset-password\?token=/);
    expect((await reset(tokenOf(link), NEW_PASSWORD)).json().user.id).toBe(owner.userId);
    expect((await reset(tokenOf(link), NEW_PASSWORD)).statusCode).toBe(404);
  });

  it('goes through a gym’s own provider only for an account that reaches nothing but that gym', async () => {
    const own = new OwnEmail();
    // A production server whose administrator set up no sender.
    const bare = await startHarness({ sameDatabaseAs: h, messagingProviders: [own], env: { NODE_ENV: 'production', REGISTRATION: 'open', LOG_LEVEL: 'silent' } });
    try {
      const [gymA, gymB] = [await registerOwner(bare), await registerOwner(bare)];
      const connect = (orgId: string) => rows("insert into org_messaging_settings (org_id, email_provider, email_from) values ($1, 'own-email', 'hi@gym.example')", [orgId]);
      const resetsFor = async (actor: Actor) => {
        expect((await forgot((await rows('select email from users where id = $1', [actor.userId]))[0].email, bare)).statusCode).toBe(204);
        return rows("select sender_org_id from messages where user_id = $1 and template_key = 'account.password_reset'", [actor.userId]);
      };
      const single = await addMemberWithAccount(bare, gymA.orgId);
      expect(await resetsFor(single)).toEqual([]); // The gym has no provider yet.
      await connect(gymA.orgId);
      await connect(gymB.orgId);

      // Staff at one gym, member at another: neither gym may see the link.
      const both = await addMemberWithAccount(bare, gymA.orgId);
      await rows('insert into org_members (org_id, user_id, role_id) values ($1, $2, $3)', [gymB.orgId, both.userId, await roleId(gymB, 'Coach')]);
      expect(await resetsFor(both)).toEqual([]);

      expect(await resetsFor(single)).toEqual([{ sender_org_id: gymA.orgId }]);
      await deliverAccountMail(bare);
      const mail = own.sent.find((s) => s.input.to.address === single.email)!;
      expect(mail.account).toEqual({ orgId: gymA.orgId });
      const token = /token=(\S+)/.exec(mail.input.text)![1]!;

      // Joining a second gym kills a link the first one has carried.
      const joined = await rows("insert into people (org_id, user_id, first_name, last_name) values ($1, $2, 'S', 'M') returning id", [gymB.orgId, single.userId]);
      expect((await reset(token, NEW_PASSWORD)).statusCode).toBe(404);
      await rows('delete from people where id = $1', [joined[0].id]);
      const done = await reset(token, NEW_PASSWORD);
      expect(done.statusCode).toBe(200);
      // The gym could have opened the link itself, so it does not confirm the address.
      expect((await call({ headers: { authorization: `Bearer ${done.json().token}` } }, 'GET', '/me')).json().emailVerified).toBe(false);
      // This server cannot send a confirmation, so apps must not keep asking for one.
      const me = await bare.app.inject({ url: '/v1/me', headers: { authorization: `Bearer ${done.json().token}` } });
      expect(me.json().emailVerified).toBeNull();
    } finally {
      await bare.close();
    }
  });

  it('never goes through a gym’s own provider for an owner', async () => {
    const own = new OwnEmail();
    const bare = await startHarness({ sameDatabaseAs: h, messagingProviders: [own], env: { NODE_ENV: 'production', REGISTRATION: 'open', LOG_LEVEL: 'silent' } });
    try {
      const owner = await registerOwner(bare);
      const coach = await addStaff(bare, owner, 'Coach');
      await rows("insert into org_messaging_settings (org_id, email_provider, email_from) values ($1, 'own-email', 'hi@gym.example')", [owner.orgId]);
      const [{ email: coachEmail }] = await rows('select email from users where id = $1', [coach.userId]);
      for (const email of [owner.email, coachEmail]) expect((await forgot(email, bare)).statusCode).toBe(204);
      await deliverAccountMail(bare);
      expect(own.sent.map((s) => s.input.to.address)).toEqual([coachEmail]);

      // A link the gym has carried does not open the account of someone who became an owner since.
      const carried = /token=(\S+)/.exec(own.sent[0]!.input.text)![1]!;
      const setRole = async (name: string) => rows('update org_members set role_id = $2 where user_id = $1', [coach.userId, await roleId(owner, name)]);
      await setRole('Owner');
      expect((await reset(carried, NEW_PASSWORD)).statusCode).toBe(404);
      await setRole('Coach');
      expect((await reset(carried, NEW_PASSWORD)).statusCode).toBe(200);
    } finally {
      await bare.close();
    }
  });
});

describe('email confirmation', () => {
  it('is asked for when an account is created, and again on request', async () => {
    const owner = await registerOwner(h);
    expect((await call(owner, 'GET', '/me')).json().emailVerified).toBe(false);
    await deliverAccountMail();
    const first = tokenOf(linkIn(owner.email, 'Confirm your email'));
    expect((await call(owner, 'POST', '/auth/resend-verification')).statusCode).toBe(204);
    await deliverAccountMail();
    const second = linkIn(owner.email, 'Confirm your email');
    expect(second.pathname).toBe('/verify-email');
    const verify = (token: string) => call(undefined, 'POST', '/auth/verify-email', { token });
    expect((await verify(first)).statusCode).toBe(404);
    expect((await call(undefined, 'POST', '/auth/reset-password', { token: tokenOf(second), password: NEW_PASSWORD })).statusCode).toBe(404);
    expect((await verify(tokenOf(second))).statusCode).toBe(204);
    expect((await verify(tokenOf(second))).statusCode).toBe(204);
    expect((await call(owner, 'GET', '/me')).json().emailVerified).toBe(true);
    // Nothing more to confirm.
    await call(owner, 'POST', '/auth/resend-verification');
    await deliverAccountMail();
    expect(mailTo(owner.email, 'Confirm your email')).toHaveLength(2);
  });
});

describe('joining as a member', () => {
  it('emails an invite whose link fills in the sign-up form', async () => {
    const owner = await registerOwner(h);
    const email = `pat+gym-${unique()}@example.com`;
    const person = (await call(owner, 'POST', `/orgs/${owner.orgId}/people`, { firstName: 'Pat', lastName: 'Person', email })).json();
    const res = (await call(owner, 'POST', `/orgs/${owner.orgId}/people/${person.id}/invite`)).json();
    expect(res.emailed).toEqual({ sent: true, detail: null });
    const url = new URL(res.url);
    expect(url.pathname).toBe(`/join/${owner.slug}`);
    expect(Object.fromEntries(url.searchParams)).toEqual({ code: res.code, email });
    await h.deliverMessages(owner.orgId);
    const [mail] = mailTo(email, 'Set up your Iron Works account');
    expect(mail!.input.text).toContain(res.url);
    expect(mail!.input.html).toContain(res.url.replaceAll('&', '&amp;'));

    await rows("insert into message_suppressions (org_id, channel, address, reason) values ($1, 'email', $2, 'bounce')", [owner.orgId, email]);
    const again = (await call(owner, 'POST', `/orgs/${owner.orgId}/people/${person.id}/invite`)).json();
    expect(again.emailed).toEqual({ sent: false, detail: SKIP.bounce });
  });

  it('records marketing consent only when the box was ticked', async () => {
    const owner = await registerOwner(h);
    const join = async (extra: object) => {
      const email = `opt-${unique()}@example.com`;
      const res = await call(undefined, 'POST', `/public/orgs/${owner.slug}/join`, { email, password: NEW_PASSWORD, firstName: 'Nia', lastName: 'New', ...extra });
      expect(res.statusCode).toBe(201);
      const consents = await rows('select channel, category, granted, source from message_consents where person_id = $1 order by channel', [res.json().memberOf[0].personId]);
      return { email, consents };
    };
    const yes = { category: 'marketing', granted: true, source: 'signup' };
    expect((await join({ marketingOptIn: true })).consents).toEqual([{ channel: 'email', ...yes }, { channel: 'sms', ...yes }]);
    expect((await join({ marketingOptIn: false })).consents).toEqual([]);
    const silent = await join({});
    expect(silent.consents).toEqual([]);
    await deliverAccountMail();
    expect(mailTo(silent.email, 'Confirm your email')).toHaveLength(1);
  });
});
