import { randomUUID } from 'node:crypto';
import { FAKE_METHODS } from '@openjim/provider-kit';
import { describe, expect, it } from 'vitest';
import { appointmentWorld } from '../test/appointments.js';
import { backUp } from '../test/backup.js';
import { addStaff, eventsOf, harnessForFile, registerOwner, startHarness, type Actor } from '../test/harness.js';
import { membershipKit } from '../test/memberships.js';
import { losingTheAnswerOf, withKeysRefused } from '../test/outages.js';

const h = harnessForFile();
const kit = membershipKit(h);
const world = appointmentWorld(h);
const { rows, ok, my } = kit;

type Json = Record<string, any>;
type Member = Actor & { personId: string; email: string };
const PASSWORD = 'member long password';
const HOUR = 3_600_000;

const preview = async (who: Actor): Promise<Json> => (await h.app.inject({ url: '/v1/me/deletion', headers: who.headers })).json();
const ask = (who: Actor, password = PASSWORD) => h.app.inject({ method: 'POST', url: '/v1/me/deletion', headers: who.headers, payload: { password } });
const deleted = async (who: Actor, password?: string) => {
  const res = await ask(who, password);
  expect(res.statusCode, res.body).toBe(204);
};
const blockers = async (who: Actor) => (await preview(who)).gyms.flatMap((g: Json) => g.blockers.map((b: Json) => b.code));
const personRow = async (personId: string) => (await rows('select * from people where id = $1', personId))[0]!;
const countOf = async (table: string, personId: string) => (await rows(`select count(*)::int as n from ${table} where person_id = $1`, personId))[0]!.n;
const anonymous = { user_id: null, first_name: 'Deleted', last_name: 'member', email: null, phone: null, notes: null, status: 'inactive', deleted_at: expect.any(Date) };

/** The refusal, and that nothing was changed by it. */
async function refusesWith(who: Member, code: string, message: string) {
  expect(await blockers(who)).toEqual([code]);
  const res = await ask(who);
  expect(res.statusCode).toBe(409);
  expect(res.json().error).toMatchObject({ code: 'deletion_blocked', message: expect.stringContaining(message) });
  expect(await personRow(who.personId)).toMatchObject({ user_id: who.userId, deleted_at: null });
}

/** Give an account a profile at another gym too. */
async function joins(who: Member, orgId: string): Promise<Member> {
  const [p] = await rows("insert into people (org_id, user_id, first_name, last_name, email, status) values ($1, $2, 'Mia', 'Member', $3, 'active') returning id", orgId, who.userId, who.email);
  return { ...who, orgId, personId: p!.id };
}

describe('deleting an account', () => {
  it('ends everything at every gym, keeps the books, and signs out', async () => {
    const [g, other] = [await kit.gym(), await kit.gym()];
    const mia = await g.member();
    const there = await joins(mia, other.owner.orgId);
    const noa = await g.member();
    const plan = await g.plan();
    const [sub, waiting] = [await g.sell(mia, plan.id), await g.sell(noa, plan.id)];
    const sessionId = await kit.addClass(g.owner, g.locationId, new Date(Date.now() + 30 * HOUR), { capacity: 1 });
    const book = async (who: Member) => (await my(who, 'POST', '/reservations', { sessionId })).json();
    expect(await book(mia)).toMatchObject({ status: 'booked' });
    expect(await book(noa)).toMatchObject({ status: 'waitlisted' });

    const before = await preview(mia);
    expect(before).toMatchObject({ canDelete: true, confirmationEmail: true });
    expect(before.gyms).toHaveLength(2);
    expect(before.gyms.find((x: Json) => x.orgId === g.owner.orgId)).toMatchObject({
      orgName: 'Iron Works', isMember: true, isStaff: false, blockers: [],
      ends: { memberships: ['Unlimited'], classes: 1, appointments: 0, paymentMethods: 1, toTeach: 0 },
      keeps: { invoices: 1, visits: 0, signatures: 0 },
    });
    // Looking changes nothing.
    expect(await kit.sub(sub.id)).toMatchObject({ status: 'active' });

    const [customer] = await rows('select provider_customer_id as id from provider_customers where person_id = $1', mia.personId);
    await deleted(mia);

    expect(await personRow(mia.personId)).toMatchObject(anonymous);
    expect(await personRow(there.personId)).toMatchObject(anonymous);
    expect(await kit.sub(sub.id)).toMatchObject({ status: 'canceled', ended_at: expect.any(Date) });
    expect(await rows('select status from invoices where person_id = $1', mia.personId)).toEqual([{ status: 'paid' }]);
    expect(await rows("select 1 from refunds where org_id = $1", g.owner.orgId)).toEqual([]);
    // The place goes to whoever was waiting.
    expect(await rows('select person_id, status from reservations where session_id = $1 order by status', sessionId)).toEqual([
      { person_id: noa.personId, status: 'booked' },
      { person_id: mia.personId, status: 'canceled' },
    ]);
    expect(await kit.sub(waiting.id)).toMatchObject({ status: 'active' });
    expect(await countOf('payment_methods', mia.personId)).toBe(0);
    expect(await h.fake.listMethods({ orgId: g.owner.orgId, account: {} }, { providerCustomerId: customer!.id })).toEqual([]);
    expect(await rows('select 1 from users where id = $1', mia.userId)).toEqual([]);
    expect((await h.app.inject({ url: '/v1/me', headers: mia.headers })).statusCode).toBe(401);
    expect((await h.app.inject({ method: 'POST', url: '/v1/auth/login', payload: { email: mia.email, password: PASSWORD } })).statusCode).toBe(401);
    expect(await eventsOf(h, g.owner.orgId, 'person.deleted')).toEqual([{ personId: mia.personId }]);
    expect(await eventsOf(h, other.owner.orgId, 'person.deleted')).toEqual([{ personId: there.personId }]);
    // The gym still has a profile to hang the invoice on, and it does not turn up when staff look for members.
    expect(await ok(g.owner, 'GET', `/people/${mia.personId}`)).toMatchObject({ firstName: 'Deleted', lastName: 'member', hasAccount: false, deletedAt: expect.any(String) });
    expect((await ok<Json[]>(g.owner, 'GET', '/people')).map((p) => p.id)).toEqual([noa.personId]);
  });

  it('sends one last email and then forgets the address, and writes nothing else to them', async () => {
    const g = await kit.gym();
    const mia = await g.member();
    await g.sell(mia, (await g.plan()).id);
    await deleted(mia);
    await h.processEvents(g.owner.orgId);
    await h.deliverMessages(g.owner.orgId);
    await h.deliverMessages(null);
    expect(h.email.sent.filter((m) => m.input.to.address === mia.email).map((m) => m.input.subject)).toEqual(['Your account has been deleted']);
    const [last] = await rows("select recipient, recipient_name, body_text, body_html, user_id, status from messages where idempotency_key = $1", `account.deleted:${mia.userId}`);
    expect(last).toEqual({ recipient: '', recipient_name: null, body_text: '', body_html: null, user_id: null, status: 'sent' });
    // The address is free for a new start, which has nothing to do with the old one.
    const again = await h.app.inject({ method: 'POST', url: `/v1/public/orgs/${g.owner.slug}/join`, payload: { email: mia.email, password: PASSWORD, firstName: 'Mia', lastName: 'Member' } });
    expect(again.statusCode, again.body).toBeLessThan(300);
    expect(again.json().memberOf[0].personId).not.toBe(mia.personId);
  });

  it('keeps no address when that email or one on its way fails', async () => {
    const g = await kit.gym();
    const mia = await g.member();
    const [due] = await rows(
      "insert into messages (org_id, person_id, channel, category, recipient, body_text, status, idempotency_key) values ($1, $2, 'email', 'transactional', $3, 'Hi', 'queued', gen_random_uuid()::text) returning id",
      g.owner.orgId, mia.personId, mia.email,
    );
    const send = h.email.send.bind(h.email);
    /** Every address is refused, and the first message is answered only once the account is gone. */
    let first = true;
    Object.assign(h.email, {
      send: async () => {
        if (first) await deleted(mia);
        first = false;
        return { status: 'rejected', reason: 'invalid_recipient', message: `${mia.email} does not exist`, retryable: false };
      },
    });
    try {
      await h.deliverMessages(g.owner.orgId);
      await h.deliverMessages(null);
    } finally {
      Object.assign(h.email, { send });
    }
    expect(await rows('select recipient, detail, status from messages where id = $1 or idempotency_key = $2', due!.id, `account.deleted:${mia.userId}`)).toEqual([
      { recipient: '', detail: null, status: 'failed' },
      { recipient: '', detail: null, status: 'failed' },
    ]);
    expect(await rows('select 1 from message_suppressions where address = $1', mia.email)).toEqual([]);
    expect(await rows("select 1 from outbox_events where org_id = $1 and payload::text like '%' || $2 || '%'", g.owner.orgId, mia.email)).toEqual([]);
  });

  it('takes the password of the account, and only so many guesses', async () => {
    const strict = await startHarness({ sameDatabaseAs: h, env: { AUTH_RATE_LIMIT_PER_MINUTE: '3' } });
    try {
      const mia = await (await kit.gym()).member();
      const guess = async (password: string) => {
        const res = await strict.app.inject({ method: 'POST', url: '/v1/me/deletion', headers: mia.headers, payload: { password } });
        return [res.statusCode, res.json().error.code];
      };
      expect(await guess('not the password')).toEqual([403, 'wrong_password']);
      await guess('nor is this');
      await guess('nor this');
      expect(await guess(PASSWORD)).toEqual([429, 'rate_limited']);
      expect(await personRow(mia.personId)).toMatchObject({ deleted_at: null });
    } finally {
      await strict.app.close();
      await strict.db.close();
    }
  });
});

describe('is refused, and changes nothing,', () => {
  it('for the only owner of a gym, until there is another', async () => {
    const owner = await registerOwner(h);
    expect(await blockers(owner)).toEqual(['sole_owner']);
    expect((await ask(owner, 'correct horse battery')).json().error).toMatchObject({ code: 'deletion_blocked', message: expect.stringContaining('Make someone else an owner first') });
    const sam = await addStaff(h, owner, 'Coach');
    const roles = await ok<Json[]>(owner, 'GET', '/roles');
    await ok(owner, 'PATCH', `/members/${sam.userId}`, { roleId: roles.find((r) => r.isOwner)!.id });
    await deleted(owner, 'correct horse battery');
    expect(await blockers(sam)).toEqual(['sole_owner']);
  });

  it('while something has not been paid, also at only one of two gyms', async () => {
    const [g, other] = [await kit.gym(), await kit.gym()];
    const mia = await g.member(null);
    const there = await joins(mia, other.owner.orgId);
    const sub = await g.sell(mia, (await g.plan()).id);
    await rows("update invoices set status = 'open' where subscription_id = $1", sub.id);
    await refusesWith(mia, 'invoice_open', 'Unlimited');
    expect(await personRow(there.personId)).toMatchObject({ user_id: mia.userId });
  });

  it('while a payment is on its way, and not once it has arrived', async () => {
    const g = await kit.gym();
    const mia = await g.member(FAKE_METHODS.pending);
    await g.sell(mia, (await g.plan()).id);
    await refusesWith(mia, 'payment_pending', 'still being processed');
    const [payment] = await rows("select provider_payment_id as id from payments where org_id = $1 and status = 'pending'", g.owner.orgId);
    h.fake.settlePayment(payment!.id, 'succeeded');
    await rows("update payments set created_at = now() - interval '30 days' where org_id = $1", g.owner.orgId);
    await h.runJob('billing.pending');
    await deleted(mia);
  });

  it('for the only guardian of a child, and whoever pays for others', async () => {
    const g = await kit.gym();
    const mia = await g.member();
    const family = await ok(g.owner, 'POST', '/families', { personId: mia.personId, role: 'guardian', with: { newPerson: { firstName: 'Kim', lastName: 'Member' }, role: 'child' } });
    const kim = family.people.find((p: Json) => p.role === 'child').personId;
    await refusesWith(mia, 'sole_guardian', 'Kim Member');

    const pat = await g.member();
    await ok(g.owner, 'POST', `/families/${family.id}/members`, { personId: pat.personId, role: 'guardian' });
    await ok(g.owner, 'PUT', `/families/${family.id}/payer`, { payerId: mia.personId });
    const plan = await g.plan();
    const sold = await ok(g.owner, 'POST', `/people/${kim}/subscriptions`, { requestId: randomUUID(), planId: plan.id, payment: { type: 'method', paymentMethodId: mia.methodId } });
    await refusesWith(mia, 'pays_for_others', 'Kim Member (Unlimited)');

    await ok(g.owner, 'PUT', `/families/${family.id}/payer`, { payerId: pat.personId });
    await deleted(mia);
    expect(await kit.sub(sold.subscription.id)).toMatchObject({ status: 'active', payment_method_id: pat.methodId });
    expect(await countOf('family_members', mia.personId)).toBe(0);
    expect(await countOf('family_members', kim)).toBe(1);
  });

  it('when it is too late to cancel an appointment for free', async () => {
    const g = await world.gym({ cancelCutoffMinutes: 24 * 60, lateCancelFeeAmount: 2000 });
    const mia = await g.member();
    const { id } = await world.created(g.staffBook(mia.personId, world.at(3, '10:00')));
    expect(await blockers(mia)).toEqual([]);
    await world.shift(id, 120);
    await refusesWith(mia, 'late_appointment', 'Personal training');
  });
});

it('cancels appointments in time, and gives back what was paid for them', async () => {
  const g = await world.gym();
  const mia = await g.member();
  const paymentMethodId = await mia.card();
  await world.created(g.book(mia, world.at(3, '10:00'), { type: 'method', paymentMethodId }));
  expect((await preview(mia)).gyms[0].ends).toMatchObject({ appointments: 1 });
  await deleted(mia);
  expect(await rows('select status from appointment_bookings where person_id = $1', mia.personId)).toEqual([{ status: 'canceled' }]);
  expect(await rows('select amount, status from refunds where org_id = $1', g.owner.orgId)).toEqual([{ amount: 5000, status: 'succeeded' }]);
  // The coach is told, without the name.
  expect(await kit.inbox(g.coach)).toContainEqual(expect.stringMatching(/Deleted member|[Cc]ancel/));
});

describe('people who work at a gym', () => {
  it('lose their access as when a colleague removes them, and a former coach keeps their pay', async () => {
    const g = await world.gym();
    const { coach, owner } = g;
    await rows("insert into coach_qualifications (org_id, user_id, name) values ($1, $2, 'First aid')", owner.orgId, coach.userId);
    await rows("update coach_profiles set bio = 'Born in Leeds' where user_id = $1", coach.userId);
    await kit.addClass(owner, g.locationId, new Date(Date.now() + 50 * HOUR), { coachUserId: coach.userId });
    const [period] = await rows("insert into pay_periods (org_id, starts_on, ends_on, currency) values ($1, '2026-01-01', '2026-01-31', 'USD') returning id", owner.orgId);
    await rows(
      "insert into pay_corrections (org_id, period_id, user_id, coach_name, amount, reason, request_id) values ($1, $2, $3, 'Alex Coach', 500, 'Bonus', gen_random_uuid())",
      owner.orgId, period!.id, coach.userId,
    );
    expect((await preview(coach)).gyms).toMatchObject([{ isMember: false, isStaff: true, blockers: [], ends: { toTeach: 1 } }]);

    await deleted(coach, 'another long password');
    expect(await eventsOf(h, owner.orgId, 'member.removed')).toEqual([{ userId: coach.userId }]);
    expect(await rows('select name, bio, photo_url, active from coach_profiles where user_id = $1', coach.userId)).toEqual([{ name: 'Former coach', bio: null, photo_url: null, active: false }]);
    expect(await rows('select 1 from coach_qualifications where user_id = $1', coach.userId)).toEqual([]);
    expect(await rows('select coach_name, amount from pay_corrections where user_id = $1', coach.userId)).toEqual([{ coach_name: 'Alex Coach', amount: 500 }]);
    // The row those hang on is no login any more.
    const [user] = await rows('select email, name, password_hash from users where id = $1', coach.userId);
    expect(user).toEqual({ email: `${coach.userId}@deleted.invalid`, name: 'Former coach', password_hash: null });
    expect(await rows('select 1 from sessions where user_id = $1', coach.userId)).toEqual([]);
  });

  it('are erased as coaches of a gym they have left before', async () => {
    const g = await world.gym();
    await ok(g.owner, 'DELETE', `/members/${g.coach.userId}`);
    await deleted(g.coach, 'another long password');
    expect(await rows('select name from coach_profiles where user_id = $1', g.coach.userId)).toEqual([{ name: 'Former coach' }]);
  });
});

it('keeps no hash of what someone asked for, from which their words could be guessed', async () => {
  const g = await world.gym();
  const mia = await g.member();
  const { rows: tables } = await h.db.pool.query("select table_name as name from information_schema.columns where table_schema = 'public' and column_name = 'request_hash'");
  // Of a broadcast, a sale and a series it is of ids, times and prices, or of words to everyone.
  const decided = ['appointment_bookings', 'appointment_series', 'broadcasts', 'client_notes', 'conversation_messages', 'cover_requests', 'kiosk_visits', 'messages', 'person_activities', 'sales'];
  expect(tables.map((t) => t.name).sort()).toEqual(decided);

  await world.created(g.staffBook(mia.personId, world.at(3, '10:00')));
  await ok(g.owner, 'POST', `/people/${mia.personId}/messages`, { requestId: randomUUID(), message: { channel: 'email', subject: 'Hi', body: 'Get well soon' } });
  await ok(g.owner, 'POST', `/people/${mia.personId}/activities`, { requestId: randomUUID(), kind: 'note', body: 'Has the flu' });
  const sessionId = await kit.addClass(g.owner, g.locationId, new Date(Date.now() + 50 * HOUR), { coachUserId: g.coach.userId });
  await ok(g.coach, 'POST', `/class-sessions/${sessionId}/cover`, { requestId: randomUUID(), note: 'Dentist' });
  const hashes = async () =>
    (await Promise.all(['appointment_bookings', 'messages', 'person_activities', 'cover_requests', 'conversation_messages'].map((name) => rows(`select request_hash from ${name} where org_id = $1 and request_hash is not null`, g.owner.orgId)))).map((r) => r.length);
  await ok(g.owner, 'PATCH', '/messaging', { memberMessages: true });
  expect((await my(mia, 'POST', '/conversation/messages', { requestId: randomUUID(), body: 'I have the flu' })).statusCode).toBe(201);
  expect(await hashes()).toEqual([1, 1, 1, 1, 1]);
  await deleted(mia);
  await deleted(g.coach, 'another long password');
  expect(await hashes()).toEqual([0, 0, 0, 0, 0]);
});

describe('what is left afterwards', () => {
  const [first, last] = ['Zebedee', 'O’Quagga-Smith'];
  const SMITH = `${first} ${last}`;

  /** Someone about whom something is written wherever that is possible, with their own words and those of staff. */
  async function traced() {
    const g = await kit.gym();
    const { orgId, userId: ownerId } = g.owner;
    const zeb = await g.member();
    const phone = `+1212${String(Date.now()).slice(-7)}`;
    const p = zeb.personId;
    await rows('update users set name = $2 where id = $1', zeb.userId, SMITH);
    await rows(
      `update people set first_name = $2, last_name = $3, phone = $4, notes = $5, lead_source = $5, lead_campaign = jsonb_build_object('referrer', $5::text), lead_lost_reason = $5,
         lead_owner_user_id = $6, follow_up_on = '2027-01-01', invite_code_hash = 'secret-hash-zeb' where id = $1`,
      p, first, last, phone, `${SMITH} has a bad knee`, ownerId,
    );
    const sold = await g.sell(zeb, (await g.plan()).id);
    const text = `Zebedee said: bad knee (${zeb.email})`;
    await rows('update subscriptions set cancel_reason = $2 where id = $1', sold.id, 'health');
    await ok(g.owner, 'POST', `/subscriptions/${sold.id}/holds`, { requestId: randomUUID(), startsOn: world.at(30, '10:00').slice(0, 10), reason: 'injury', note: text });
    await rows("insert into person_activities (org_id, person_id, kind, body, data) values ($1, $2, 'enquiry', $3, jsonb_build_object('email', $3::text)), ($1, $2, 'note', $3, null)", orgId, p, text);
    await rows('insert into client_notes (org_id, person_id, author_user_id, body, request_id) values ($1, $2, $3, $4, gen_random_uuid())', orgId, p, ownerId, text);
    await rows('insert into trials (org_id, person_id, email_key) values ($1, $2, $3)', orgId, p, zeb.email);
    await rows("insert into trial_links (token_hash, org_id, person_id, email, expires_at) values ($3, $1, $2, $4, now() + interval '1 day')", orgId, p, randomUUID(), zeb.email);
    await rows("insert into checkin_credentials (org_id, person_id, kind, value_hash, label) values ($1, $2, 'nfc', 'tag-zeb', $3)", orgId, p, text);
    await rows('insert into training_preferences (org_id, person_id, show_on_leaderboards) values ($1, $2, true)', orgId, p);
    await rows("insert into checkins (org_id, person_id, location_id, method, override_reason) values ($1, $2, $3, 'staff', $4)", orgId, p, g.locationId, text);
    const [movement] = await rows('select id from movements where org_id = $1 limit 1', orgId);
    await rows("insert into manual_lifts (org_id, person_id, request_id, movement_id, reps, grams, unit, performed_on) values ($1, $2, gen_random_uuid(), $3, 1, 90000, 'kg', '2026-01-01')", orgId, p, movement!.id);
    await rows("insert into message_suppressions (org_id, channel, address, reason) values ($1, 'sms', $2, 'stop'), ($1, 'email', $3, 'manual'), (null, 'email', $3, 'bounce')", orgId, phone, zeb.email);
    const message = (to: string, person: string | null, body: string, { status = 'sent', about = null as string | null } = {}) =>
      rows(
        `insert into messages (org_id, person_id, about_person_id, channel, category, recipient, recipient_name, subject, body_text, body_html, status, detail, idempotency_key, provider, provider_message_id)
         values ($1, $2, $7, 'email', 'transactional', $3, $4, $5, $5, $5, $6, $5, gen_random_uuid()::text, 'fake-email', gen_random_uuid()::text) returning id`,
        orgId, person, to, person === p ? SMITH : null, body, status, about,
      );
    const [sent] = await message(zeb.email, p, text);
    const [queued] = await message(zeb.email, p, text, { status: 'queued' });
    // To staff, to them as staff, and to somebody who paid for them.
    await message('desk@example.com', null, `New enquiry from ${SMITH}.`, { about: p });
    await message(zeb.email, null, `Hi ${SMITH}, here is the rota`);
    const pat = await g.member();
    await message(pat.email, pat.personId, `About ${SMITH}:\n\nA receipt`, { about: p });
    const [untouched] = await message(pat.email, pat.personId, 'Your class tomorrow');
    await h.app.inject({
      method: 'POST', url: `/v1/webhooks/sms/fake-sms/${orgId}`,
      ...(({ headers, rawBody }) => ({ headers: { 'content-type': 'application/json', ...(headers as Record<string, string>) }, payload: rawBody }))(
        h.sms.signWebhook([{ type: 'inbound', providerMessageId: randomUUID(), from: phone, to: '+15559990000', body: `It is ${text}` }]),
      ),
    });
    await rows(
      "insert into outbox_events (org_id, type, payload) values ($1, 'message.failed', jsonb_build_object('messageId', $2::text, 'personId', $3::text, 'channel', 'email', 'status', 'bounced', 'detail', $4::text)), ($1, 'lead.created', jsonb_build_object('personId', $3::text, 'source', $4::text))",
      orgId, sent!.id, p, text,
    );
    await rows("insert into staff_invites (org_id, email, name, role_id, token_hash, expires_at, accepted_at) select $1, $2, $3, id, gen_random_uuid()::text, now(), now() from roles where org_id = $1 limit 1", orgId, zeb.email, SMITH);
    await ok(g.owner, 'POST', '/documents', { name: 'Waiver', body: 'I take care', required: true });
    const [document] = await ok<Json[]>(g.owner, 'GET', '/documents');
    const signed = await my(zeb, 'POST', `/documents/${document!.id}/sign`, { version: 1, signedName: SMITH });
    expect(signed.statusCode, signed.body).toBeLessThan(300);
    return { g, zeb, phone, sent: sent!.id as string, queued: queued!.id as string, untouched: untouched!.id as string, pat };
  }

  /** Every row of the database that has one of these in it, by table. */
  async function searchFor(...values: string[]): Promise<Record<string, Json[]>> {
    const found: Record<string, Json[]> = {};
    for (const { name } of await rows("select tablename as name from pg_tables where schemaname = 'public'")) {
      const hits = await rows(`select to_jsonb(t) as row from public.${name} t where exists (select 1 from unnest($1::text[]) v where position(lower(v) in lower(to_jsonb(t)::text)) > 0)`, values);
      if (hits.length) found[name] = hits.map((r) => r.row);
    }
    return found;
  }

  it('is a signature, and nothing else that says who they were', async () => {
    const { g, zeb, phone, sent, queued, untouched } = await traced();
    const [signature] = await rows('select * from signatures where person_id = $1', zeb.personId);
    await deleted(zeb);
    await h.processEvents(g.owner.orgId);
    await h.deliverMessages(g.owner.orgId);
    await h.deliverMessages(null);

    const traces = await searchFor(SMITH, 'Zebedee said', zeb.email, phone, 'bad knee', 'injury', 'secret-hash-zeb', 'tag-zeb');
    expect(Object.keys(traces)).toEqual(['signatures']);
    expect(h.errors).toEqual([]);
    expect(await rows('select * from signatures where person_id = $1', zeb.personId)).toEqual([{ ...signature, signed_by_user_id: null }]);
    expect(await rows('select status, body_text from messages where id = any($1) order by status', [sent, queued])).toEqual([{ status: 'canceled', body_text: '' }, { status: 'sent', body_text: '' }]);
    expect(await rows('select body_text from messages where id = $1', untouched)).toEqual([{ body_text: 'Your class tomorrow' }]);
    expect(await countOf('checkins', zeb.personId)).toBe(1);
    expect((await rows("select granted from message_consents where person_id = $1 order by id desc limit 1", zeb.personId))).not.toEqual([{ granted: true }]);
  });

  it('is not filled again by what staff do, or by reports that come late', async () => {
    const { g, zeb, phone, sent } = await traced();
    const plan = await g.plan();
    const person = `/people/${zeb.personId}`;
    const [providerMessage] = await rows('select provider_message_id as id from messages where id = $1', sent);
    await deleted(zeb);
    const refused = { statusCode: 409, code: 'person_deleted' };
    const attempt = async (method: 'POST' | 'PATCH', path: string, payload: object) => {
      const res = await kit.call(g.owner, method, path, payload);
      return { statusCode: res.statusCode, code: res.json().error?.code };
    };
    expect(await attempt('PATCH', person, { firstName: 'Zebedee' })).toEqual(refused);
    expect(await attempt('POST', `${person}/subscriptions`, { requestId: randomUUID(), planId: plan.id, payment: { type: 'manual' } })).toEqual(refused);
    expect(await attempt('POST', `${person}/activities`, { requestId: randomUUID(), kind: 'note', body: 'Was Zebedee' })).toEqual(refused);
    expect(await attempt('POST', `${person}/messages`, { requestId: randomUUID(), message: { channel: 'email', subject: 'Hi', body: 'Hi' } })).toEqual(refused);

    for (const event of [
      { type: 'bounced', permanent: true, detail: `${zeb.email} is unknown` },
      { type: 'complained' },
    ]) {
      const { headers, rawBody } = h.email.signWebhook([{ ...event, providerMessageId: providerMessage!.id, messageId: sent } as never]);
      const res = await h.app.inject({ method: 'POST', url: '/v1/webhooks/email/fake-email', headers: { 'content-type': 'application/json', ...(headers as Record<string, string>) }, payload: rawBody });
      expect(res.statusCode).toBeLessThan(300);
    }
    expect(Object.keys(await searchFor(zeb.email, phone, 'Was Zebedee'))).toEqual(
      // The last message waits to be sent.
      ['messages'],
    );
    expect(await rows('select org_id from messages where recipient = $1', zeb.email)).toEqual([{ org_id: null }]);
  });

  it('has been decided on for every table that says something about people', async () => {
    /** What happens to the column when the person or account in it is deleted. A new column belongs in docs/architecture.md too. */
    const removed = 'the row is deleted';
    const emptied = 'the row stays, without what it says about them';
    const unlinked = 'becomes null, or an id that leads to nobody';
    const kept = 'kept on purpose';
    const DECIDED: Record<string, string> = {
      'appointment_bookings.person_id': emptied, 'appointment_series.person_id': kept, 'automation_runs.person_id': kept, 'broadcasts.cursor_person_id': kept,
      'checkin_credentials.person_id': removed, 'checkins.person_id': emptied, 'client_notes.person_id': removed, 'client_notes.author_user_id': removed,
      'families.payer_id': unlinked, 'family_members.person_id': removed, 'invoices.person_id': kept, 'invoices.payer_id': kept, 'kiosk_visits.person_id': removed,
      'manual_lifts.person_id': removed, 'message_consents.person_id': kept, 'messages.person_id': emptied, 'messages.about_person_id': emptied, 'messages.user_id': removed, 'messages.recipient': emptied,
      'message_suppressions.address': removed, 'payment_methods.person_id': removed, 'people.user_id': unlinked, 'people.email': emptied, 'people.phone': emptied,
      'person_activities.person_id': removed, 'person_divisions.person_id': removed, 'provider_customers.person_id': removed, 'reservations.person_id': kept,
      'results.person_id': removed, 'signatures.person_id': kept, 'signatures.guardian_id': kept, 'signatures.signed_by_user_id': unlinked,
      'conversations.person_id': removed, 'conversations.phone': removed, 'conversations.assigned_user_id': unlinked, 'conversation_messages.author_person_id': removed,
      'conversation_messages.author_user_id': unlinked, 'conversation_messages.address': removed, 'conversation_numbers.person_id': removed, 'conversation_numbers.phone': removed,
      'inbox_notices.user_id': removed, 'push_devices.user_id': removed, 'push_preferences.user_id': removed,
      'staff_invites.email': removed, 'subscriptions.person_id': emptied, 'training_preferences.person_id': removed, 'trial_links.person_id': removed,
      'trial_links.email': removed, 'trials.person_id': emptied, 'trials.email_key': emptied,
      'users.email': removed, 'sessions.user_id': removed, 'user_tokens.user_id': removed, 'org_members.user_id': removed, 'report_summaries.user_id': removed,
      'coach_profiles.user_id': emptied, 'coach_calendar_feeds.user_id': removed, 'coach_class_types.user_id': kept, 'coach_date_hours.user_id': removed,
      'coach_notes.user_id': removed, 'coach_pay_rates.user_id': kept, 'coach_qualifications.user_id': removed, 'coach_time_off.user_id': removed,
      'coach_weekly_hours.user_id': removed, 'cover_invitations.user_id': kept, 'cover_requests.user_id': emptied, 'pay_corrections.user_id': kept, 'pay_lines.user_id': kept,
      'appointments.coach_user_id': kept, 'appointment_types.coach_user_ids': kept, 'class_series.coach_user_id': unlinked, 'class_series_assistants.user_id': kept,
      'class_session_assistants.user_id': kept, 'class_sessions.coach_user_id': unlinked, 'lead_settings.notify_user_ids': removed,
    };
    /** Who did something: the id is all there is, and it goes with the account. */
    const BY = /^(created|invited|closed|decided|requested|accepted|logged)_by$|(^|_)by_user_id$|^lead_owner_user_id$/;
    const columns = await rows(`
      select distinct c.table_name || '.' || c.column_name as at, c.column_name as name from (
        select t.relname as table_name, a.attname::text as column_name, t.oid as table_id, a.attnum from pg_class t join pg_attribute a on a.attrelid = t.oid
        where t.relkind = 'r' and t.relnamespace = 'public'::regnamespace and a.attnum > 0 and not a.attisdropped) c
      where (
        c.column_name ~ '(^|_)(person|user|payer|guardian|customer|member|coach)_ids?$' or c.column_name ~ '(^|_)(email|phone|address|recipient)(_key)?$' or c.column_name ~ '_by$'
        or exists (
          select 1 from pg_constraint k
          where k.contype = 'f' and k.confrelid in ('people'::regclass, 'users'::regclass) and k.conrelid = c.table_id and c.attnum = any (k.conkey)
            and c.column_name <> 'org_id'))
      order by 1`);
    /** Of the gym itself, or of a provider. */
    const NOT_PEOPLE = ['cover_requests.respond_by', 'messages.spared_by', 'org_messaging_settings.postal_address', 'payments.method_changed_by', 'payments.provider_customer_id', 'provider_customers.provider_customer_id'];
    const undecided = columns.filter((c) => !BY.test(c.name) && !NOT_PEOPLE.includes(c.at) && !(c.at in DECIDED)).map((c) => c.at);
    expect(undecided, 'Decide in account-deletion.service.ts what happens to these when someone deletes their account, then list them here and in docs/architecture.md').toEqual([]);
    expect(Object.keys(DECIDED).filter((at) => !columns.some((c) => c.at === at))).toEqual([]);
  });
});

describe('when the payment provider refuses the keys of the gym', () => {
  const notices = (orgId: string) => rows("select recipient, status, subject, body_text from messages where org_id = $1 and template_key = 'billing.card_left_at_provider'", orgId);

  it('is not held up, and the gym is told what to remove there, without a name', async () => {
    const g = await kit.gym();
    const mia = await g.member();
    const sub = await g.sell(mia, (await g.plan()).id);
    const [customer] = await rows('select provider_customer_id as id from provider_customers where person_id = $1', mia.personId);
    // The person themselves can wait for new keys.
    const byHand = await withKeysRefused(h.fake, () => my(mia, 'DELETE', `/payment-methods/${mia.methodId}`));
    expect(byHand.statusCode).toBeGreaterThanOrEqual(400);
    expect(await countOf('payment_methods', mia.personId)).toBe(1);

    await withKeysRefused(h.fake, () => deleted(mia));
    expect(await personRow(mia.personId)).toMatchObject(anonymous);
    expect(await kit.sub(sub.id)).toMatchObject({ status: 'canceled' });
    expect(await countOf('payment_methods', mia.personId)).toBe(0);
    const told = await notices(g.owner.orgId);
    expect(told).toMatchObject([{ recipient: g.owner.email, status: 'queued', body_text: expect.stringContaining(customer!.id) }]);
    expect(JSON.stringify(told)).not.toMatch(/Mia|Member/);
  });

  it('nor when the provider is not installed any more', async () => {
    const g = await kit.gym();
    const mia = await g.member();
    await rows("update provider_customers set provider = 'gone' where person_id = $1", mia.personId);
    await rows("update payment_methods set provider = 'gone' where person_id = $1", mia.personId);
    await rows("update orgs set payment_provider = 'gone' where id = $1", g.owner.orgId);
    await deleted(mia);
    expect(await notices(g.owner.orgId)).toMatchObject([{ status: 'queued', subject: expect.stringContaining('gone') }]);
  });

  it('and nobody is told when it let go of them', async () => {
    const g = await kit.gym();
    await deleted(await g.member());
    expect(await notices(g.owner.orgId)).toEqual([]);
  });
});

describe('things that happen at the same time', () => {
  it('goes on where it stopped when the payment provider does not answer', async () => {
    const g = await kit.gym();
    const mia = await g.member();
    await g.sell(mia, (await g.plan()).id);
    const res = await losingTheAnswerOf(h.fake, 'detachMethod', () => ask(mia), false);
    expect([res.statusCode, res.json().error.code]).toEqual([502, 'payment_provider_unavailable']);
    expect(await personRow(mia.personId)).toMatchObject({ first_name: 'Mia', user_id: mia.userId });
    expect(await countOf('payment_methods', mia.personId)).toBe(1);
    await deleted(mia);
    expect(await personRow(mia.personId)).toMatchObject(anonymous);
    expect(await eventsOf(h, g.owner.orgId, 'subscription.ended')).toHaveLength(1);
  });

  it('ends nothing when the payment provider does not answer to begin with', async () => {
    const g = await kit.gym();
    const mia = await g.member();
    const sub = await g.sell(mia, (await g.plan()).id);
    const res = await losingTheAnswerOf(h.fake, 'listMethods', () => ask(mia), false);
    expect([res.statusCode, res.json().error]).toMatchObject([502, { code: 'payment_provider_unavailable', message: expect.stringContaining('nothing was changed') }]);
    expect(await kit.sub(sub.id)).toMatchObject({ status: 'active' });
    await deleted(mia);
  });

  it('has one outcome when it is asked twice at once', async () => {
    const g = await kit.gym();
    const mia = await g.member();
    await g.sell(mia, (await g.plan()).id);
    const answers = await Promise.all([ask(mia), ask(mia)]);
    expect(answers.map((r) => r.statusCode)).toContain(204);
    expect(answers.every((r) => r.statusCode < 500), answers.map((r) => r.body).join()).toBe(true);
    expect(await personRow(mia.personId)).toMatchObject(anonymous);
    expect(await eventsOf(h, g.owner.orgId, 'person.deleted')).toHaveLength(1);
    expect(await rows('select 1 from messages where idempotency_key = $1', `account.deleted:${mia.userId}`)).toHaveLength(1);
  });

  it('never loses a renewal that is charged meanwhile', async () => {
    const g = await kit.gym();
    const plan = await g.plan();
    for (let i = 0; i < 4; i++) {
      const mia = await g.member();
      const sub = await g.sell(mia, plan.id);
      await rows("update subscriptions set current_period_end = now() - interval '1 minute' where id = $1", sub.id);
      const [res] = await Promise.all([ask(mia), h.runJob('billing.renewals')]);
      expect([204, 409]).toContain(res.statusCode);
      const open = await rows("select 1 from invoices where person_id = $1 and status = 'open'", mia.personId);
      const pending = await rows("select 1 from payments p join invoices i on i.id = p.invoice_id where i.person_id = $1 and p.status = 'pending'", mia.personId);
      if (res.statusCode === 204) expect([open, pending]).toEqual([[], []]);
      else await deleted(mia);
      // Whatever was charged belongs to an invoice that says so.
      const paid = await rows("select i.status from payments p join invoices i on i.id = p.invoice_id where i.person_id = $1 and p.status = 'succeeded'", mia.personId);
      expect(paid.every((p) => p.status === 'paid')).toBe(true);
      expect(await kit.sub(sub.id)).toMatchObject({ status: 'canceled' });
    }
    expect(h.errors).toEqual([]);
  });

  it('leaves nothing behind that staff were adding at that moment', async () => {
    const g = await kit.gym();
    const plan = await g.plan({ priceAmount: 0 });
    const sessionId = await kit.addClass(g.owner, g.locationId, new Date(Date.now() + 30 * HOUR));
    for (let i = 0; i < 6; i++) {
      const mia = await g.member(null);
      const add = (path: string, payload: object) => kit.call(g.owner, 'POST', path, payload);
      const [res, ...added] = await Promise.all([
        ask(mia),
        add(`/people/${mia.personId}/subscriptions`, { requestId: randomUUID(), planId: plan.id, payment: { type: 'manual' } }),
        add(`/class-sessions/${sessionId}/reservations`, { personId: mia.personId, override: true }),
        add(`/people/${mia.personId}/activities`, { requestId: randomUUID(), kind: 'note', body: 'Asked for a towel' }),
      ]);
      expect(added.every((r) => r.statusCode < 500), added.map((r) => r.body).join()).toBe(true);
      if (res.statusCode !== 204) await deleted(mia);
      expect(await rows("select 1 from subscriptions where person_id = $1 and status in ('active', 'past_due')", mia.personId)).toEqual([]);
      expect(await rows("select 1 from reservations where person_id = $1 and status <> 'canceled'", mia.personId)).toEqual([]);
      expect(await countOf('person_activities', mia.personId)).toBe(0);
    }
  });
});

it('leaves everyone else as they were', async () => {
  const g = await kit.gym();
  const [mia, noa] = [await g.member(), await g.member()];
  const elsewhere = await registerOwner(h);
  // The same address at a gym that knows it without the account is somebody that gym has written down by itself.
  const [lead] = await rows("insert into people (org_id, first_name, last_name, email) values ($1, 'Mia', 'Member', $2) returning *", elsewhere.orgId, mia.email);
  const plan = await g.plan();
  const hers = await g.sell(noa, plan.id);
  const before = await rows('select * from people where id = $1', noa.personId);
  await deleted(mia);
  expect(await rows('select * from people where id = $1', noa.personId)).toEqual(before);
  expect(await rows('select * from people where id = $1', lead!.id)).toEqual([lead]);
  expect(await kit.sub(hers.id)).toMatchObject({ status: 'active' });
  expect(await countOf('payment_methods', noa.personId)).toBe(1);
  expect((await h.app.inject({ url: '/v1/me', headers: noa.headers })).statusCode).toBe(200);
});

describe('someone with the same name as', () => {
  it('the gym takes nothing along that the gym wrote to others', async () => {
    const g = await kit.gym();
    const joined = await h.app.inject({
      method: 'POST', url: `/v1/public/orgs/${g.owner.slug}/join`,
      payload: { email: `${randomUUID()}@example.com`, password: PASSWORD, firstName: 'Iron', lastName: 'Works' },
    });
    expect(joined.statusCode, joined.body).toBeLessThan(300);
    const roles = await ok<Json[]>(g.owner, 'GET', '/roles');
    await ok(g.owner, 'POST', '/invites', { email: 'sam@example.com', name: 'Sam', roleId: roles.find((r) => r.name === 'Coach')!.id });
    const invite = () => rows("select * from messages where org_id = $1 and template_key = 'staff.invite'", g.owner.orgId);
    const before = await invite();
    expect(before).toMatchObject([{ recipient: 'sam@example.com', status: 'queued', body_text: expect.stringContaining('Sent by Iron Works') }]);
    const stranger = { headers: { authorization: `Bearer ${joined.json().token}` } } as Actor;
    await deleted(stranger);
    expect(await invite()).toEqual(before);
  });

  it('another child takes nothing along that was written to the guardian of that one', async () => {
    const g = await kit.gym();
    const about = (personId: string) => rows('select status, body_text, about_person_id from messages where org_id = $1 and about_person_id = $2', g.owner.orgId, personId);
    // Somebody else pays for Mia, and is told about it.
    const [mia, payer, guardian] = [await g.member(), await g.member(), await g.member()];
    const family = await ok(g.owner, 'POST', '/families', { personId: payer.personId, role: 'guardian', with: { personId: mia.personId, role: 'adult' } });
    await ok(g.owner, 'PUT', `/families/${family.id}/payer`, { payerId: payer.personId });
    await ok(g.owner, 'POST', `/people/${mia.personId}/subscriptions`, { requestId: randomUUID(), planId: (await g.plan()).id, payment: { type: 'method', paymentMethodId: payer.methodId } });
    await h.processEvents(g.owner.orgId);
    // Another family has a child of the same name.
    const { people: others } = await ok(g.owner, 'POST', '/families', { personId: guardian.personId, role: 'guardian', with: { newPerson: { firstName: 'Mia', lastName: 'Member' }, role: 'child' } });
    const child = others.find((p: Json) => p.role === 'child').personId;
    await ok(g.owner, 'POST', `/people/${child}/messages`, { requestId: randomUUID(), message: { channel: 'email', subject: 'Hi', body: 'Bring a towel' } });
    const [old] = await rows(
      "insert into messages (org_id, channel, category, recipient, body_text, idempotency_key) values ($1, 'email', 'transactional', 'desk@example.com', 'About Mia Member: from before', 'old') returning *",
      g.owner.orgId,
    );
    expect(await about(mia.personId)).toContainEqual(expect.objectContaining({ status: 'queued', body_text: expect.stringContaining('About Mia Member') }));
    const before = await about(child);
    expect(before).toMatchObject([{ status: 'queued', body_text: expect.stringContaining('About Mia Member') }]);
    await deleted(mia);
    expect((await about(mia.personId)).filter((m) => m.body_text !== '' || m.status === 'queued')).toEqual([]);
    expect(await about(child)).toEqual(before);
    expect(await rows('select * from messages where id = $1', old!.id)).toEqual([old]);
  });
});

it('empties what a coach was told about someone', async () => {
  const g = await world.gym();
  const mia = await g.member();
  await world.created(g.staffBook(mia.personId, world.at(3, '10:00')));
  await h.processEvents(g.owner.orgId);
  const told = () => rows("select status, body_text, about_person_id from messages where org_id = $1 and template_key = 'coach.appointment_booked'", g.owner.orgId);
  expect(await told()).toMatchObject([{ body_text: expect.stringContaining('Mia'), about_person_id: mia.personId }]);
  await deleted(mia);
  expect(await told()).toMatchObject([{ status: 'canceled', body_text: '' }]);
});

it('takes back an invite to the staff of a gym they never belonged to', async () => {
  const [g, elsewhere] = [await kit.gym(), await registerOwner(h)];
  const mia = await g.member();
  const [role] = await rows("select id from roles where org_id = $1 and name = 'Coach'", elsewhere.orgId);
  const invite = (email: string) => ok(elsewhere, 'POST', '/invites', { email, name: 'Mia Member', roleId: role!.id });
  await invite(mia.email);
  await invite('mia.member@example.com');
  // The email has long been cleared away, or was never sent.
  await rows('delete from messages where org_id = $1', elsewhere.orgId);
  await deleted(mia);
  expect(await rows('select email from staff_invites where org_id = $1', elsewhere.orgId)).toEqual([{ email: 'mia.member@example.com' }]);
});

it('can be done again after a backup from before it was restored', async () => {
  const g = await kit.gym();
  const mia = await g.member();
  await g.sell(mia, (await g.plan()).id);
  const restore = await backUp(h);
  await deleted(mia);
  await restore();
  // The provider let go of the card, and the server does not know.
  expect(await personRow(mia.personId)).toMatchObject({ first_name: 'Mia' });
  await deleted(mia);
  expect(await personRow(mia.personId)).toMatchObject(anonymous);
  expect(await rows('select 1 from users where id = $1', mia.userId)).toEqual([]);
});
