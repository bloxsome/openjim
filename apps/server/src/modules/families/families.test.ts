import { randomUUID } from 'node:crypto';
import { memberCode } from '@openjim/checkin-code';
import { FAKE_METHODS } from '@openjim/provider-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addDays, localDate } from '../../lib/time.js';
import { appointmentWorld } from '../../test/appointments.js';
import { checkinWorld } from '../../test/checkin.js';
import { addMemberWithAccount, addStaff, registerOwner, startHarness, type Actor, type Harness } from '../../test/harness.js';

let h: Harness;
let w: ReturnType<typeof checkinWorld>;
beforeAll(async () => {
  h = await startHarness();
  w = checkinWorld(h);
});
afterAll(() => h.close());

type Member = Actor & { personId: string; email: string };
type Gym = Awaited<ReturnType<typeof w.gym>>;
type Json = Record<string, any>;

const DAY = 86_400_000;
const rows = async (sql: string, params: unknown[]): Promise<Json[]> => (await h.db.pool.query(sql, params)).rows;
const reply = async (of: Promise<{ statusCode: number; json: () => any }>) => {
  const res = await of;
  return [res.statusCode, res.json().error?.message] as const;
};

/** Requests of one person at the gym, about themselves or about the child `about`. */
const my = (who: Actor, about?: string) => {
  const headers = { ...who.headers, ...(about ? { 'x-person-id': about } : {}) };
  const send = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, payload?: object) =>
    h.app.inject({ method, url: `/v1/my/orgs/${who.orgId}${path}`, headers, ...(payload ? { payload } : {}) });
  return { send, ok: (...args: Parameters<typeof send>) => w.ok(send(...args)) };
};
const staff = (g: Actor, method: 'GET' | 'POST' | 'PATCH' | 'DELETE' | 'PUT', path: string, payload?: object) =>
  h.app.inject({ method, url: `/v1/orgs/${g.orgId}${path}`, headers: g.headers, ...(payload ? { payload } : {}) });

const newChild = (firstName: string) => ({ newPerson: { firstName, lastName: 'Lee' }, role: 'child' as const });

/** Rename a member, so that messages about several people can be told apart. */
async function named(g: Gym, firstName: string): Promise<Member> {
  const member = await addMemberWithAccount(h, g.orgId);
  await rows('update people set first_name = $2, last_name = $3 where id = $1', [member.personId, firstName, 'Lee']);
  return member;
}

/** Pat, a guardian, with the child Kim. Pat pays unless `payer` is false. */
async function family({ payer = true, provider = true } = {}) {
  const g = await w.gym();
  if (provider) await rows("update orgs set payment_provider = 'fake' where id = $1", [g.orgId]);
  const pat = await named(g, 'Pat');
  const made = await w.ok(staff(g, 'POST', '/families', { personId: pat.personId, role: 'guardian', with: newChild('Kim') }));
  const kim = made.people[1].personId as string;
  const at = `/families/${made.id}`;
  if (payer) await w.ok(staff(g, 'PUT', `${at}/payer`, { payerId: pat.personId }));
  const add = async (firstName: string, role: 'guardian' | 'adult') => {
    const person = await named(g, firstName);
    await w.ok(staff(g, 'POST', `${at}/members`, { personId: person.personId, role }));
    return person;
  };
  const events = async (type: string) => w.events(g, type);
  return { g, id: made.id as string, at, pat, kim, add, events };
}

async function card(who: Member, providerMethodId: string = FAKE_METHODS.ok): Promise<string> {
  const setup = await my(who).ok('POST', '/payment-methods/setup', {});
  h.fake.attachMethod({ providerCustomerId: setup.data.customerId }, providerMethodId);
  return (await my(who).ok('POST', '/payment-methods', { providerMethodId })).id;
}
const plan = async (g: Gym, extra: object = {}): Promise<Json> =>
  w.ok(staff(g, 'POST', '/plans', { name: 'Unlimited', kind: 'recurring', priceAmount: 9000, intervalUnit: 'month', ...extra }));
const buying = (planId: string, paymentMethodId: string) => ({ requestId: randomUUID(), planId, payment: { type: 'method', paymentMethodId } });
const sell = (g: Gym, personId: string, planId: string, paymentMethodId: string) => staff(g, 'POST', `/people/${personId}/subscriptions`, buying(planId, paymentMethodId));
const methodOf = async (subscriptionId: string) => (await rows('select payment_method_id from subscriptions where id = $1', [subscriptionId]))[0]!.payment_method_id;
/** Make a membership due for renewal. */
const makeDue = (subscriptionId: string) => rows("update subscriptions set current_period_end = now() - interval '1 minute' where id = $1", [subscriptionId]);

describe('staff link people', () => {
  it('with a new child of whom only the name is kept', async () => {
    const { g, id, pat, kim, events } = await family();
    const view = { id, payerId: pat.personId, people: [
      { personId: pat.personId, firstName: 'Pat', lastName: 'Lee', role: 'guardian', hasAccount: true },
      { personId: kim, firstName: 'Kim', lastName: 'Lee', role: 'child', hasAccount: false },
    ] };
    expect(await w.ok(staff(g, 'GET', `/people/${kim}/family`))).toEqual(view);
    expect(await w.ok(staff(g, 'GET', `/people/${pat.personId}/family`))).toEqual(view);
    expect(await w.ok(staff(g, 'GET', `/people/${kim}`))).toMatchObject({ email: null, phone: null, notes: null, status: 'lead' });
    const set = await events('family.member_set');
    expect(set).toHaveLength(2);
    expect(set).toEqual(expect.arrayContaining([{ familyId: id, personId: pat.personId, role: 'guardian' }, { familyId: id, personId: kim, role: 'child' }]));
    expect(await events('family.payer_changed')).toEqual([{ familyId: id, payerId: pat.personId }]);
    const single = await named(g, 'Sue');
    expect(await w.ok(staff(g, 'GET', `/people/${single.personId}/family`))).toBeNull();
  });

  it('only with the permission to manage people, and only people of their own gym', async () => {
    const { g, id, at, kim, pat } = await family();
    const coach = await addStaff(h, g, 'Coach');
    const adult = await named(g, 'Ann');
    const changes = (who: Actor, personId: string) => [
      staff(who, 'POST', '/families', { personId, role: 'guardian', with: newChild('Max') }),
      staff(who, 'POST', `${at}/members`, { personId, role: 'adult' }),
      staff(who, 'PATCH', `${at}/members/${kim}`, { role: 'adult' }),
      staff(who, 'DELETE', `${at}/members/${kim}`),
      staff(who, 'PUT', `${at}/payer`, { payerId: null }),
    ];
    for (const change of changes(coach, adult.personId)) expect((await change).statusCode).toBe(403);

    const other = await registerOwner(h, 'Another gym');
    for (const change of changes(other, adult.personId)) expect((await change).statusCode).toBe(404);
    expect((await staff(other, 'GET', `/people/${kim}/family`)).statusCode).toBe(404);
    // The other way round: somebody of another gym cannot be brought in, or made to pay.
    const stranger = await addMemberWithAccount(h, other.orgId);
    expect((await staff(g, 'POST', `${at}/members`, { personId: stranger.personId, role: 'adult' })).statusCode).toBe(404);
    expect((await staff(g, 'PUT', `${at}/payer`, { payerId: stranger.personId })).statusCode).toBe(404);
    // Someone of this gym pays only for a family they are in.
    expect((await staff(g, 'PUT', `${at}/payer`, { payerId: adult.personId })).statusCode).toBe(404);
    expect((await w.ok(staff(g, 'GET', `/people/${pat.personId}/family`))).id).toBe(id);
  });

  it('and choose who pays only with the permission to charge people', async () => {
    const { g, id, at, pat, add } = await family();
    const ann = await add('Ann', 'adult');
    const { subscription } = await w.ok(sell(g, pat.personId, (await plan(g)).id, await card(pat)));
    await card(ann);
    await w.ok(staff(g, 'POST', '/roles', { name: 'Greeter', permissions: ['people.read', 'people.manage'] }));
    const greeter = await addStaff(h, g, 'Greeter');
    const theirs = await methodOf(subscription.id);
    expect((await staff(greeter, 'PUT', `/subscriptions/${subscription.id}/payment-method`, { paymentMethodId: theirs })).statusCode).toBe(403);
    for (const payerId of [ann.personId, null]) expect((await staff(greeter, 'PUT', `${at}/payer`, { payerId })).statusCode).toBe(403);
    expect(await w.ok(staff(greeter, 'GET', `/people/${ann.personId}/family`))).toMatchObject({ id, payerId: pat.personId });
  });

  it('into one family at a time, also when two are made at once', async () => {
    const { g, at, kim, pat } = await family();
    expect(await reply(staff(g, 'POST', `${at}/members`, { personId: kim, role: 'child' }))).toEqual([409, 'Kim Lee is already in this family']);
    const ann = await named(g, 'Ann');
    const tries = await Promise.all(['Max', 'Lou'].map((name) => reply(staff(g, 'POST', '/families', { personId: ann.personId, role: 'guardian', with: newChild(name) }))));
    expect(tries.map(([status]) => status).sort()).toEqual([201, 409]);
    expect(tries.find(([status]) => status === 409)![1]).toBe('Ann Lee is in another family. Take them out of it first');
    // What was refused left nothing behind.
    expect(await rows("select 1 from people where org_id = $1 and first_name in ('Max', 'Lou')", [g.orgId])).toHaveLength(1);
    expect((await staff(g, 'POST', '/families', { personId: pat.personId, role: 'guardian', with: { personId: ann.personId, role: 'adult' } })).statusCode).toBe(409);
  });

  it('two at once with the same two people in either order, and one of them is told why not', async () => {
    const { g } = await family();
    for (let round = 0; round < 12; round++) {
      const [ann, bob] = [await named(g, 'Ann'), await named(g, 'Bob')];
      const make = (one: Member, two: Member) => reply(staff(g, 'POST', '/families', { personId: one.personId, role: 'adult', with: { personId: two.personId, role: 'adult' } }));
      expect((await Promise.all([make(ann, bob), make(bob, ann)])).map(([status]) => status).sort()).toEqual([201, 409]);
    }
  });

  it('but never leave a child without a guardian, or make a child of someone with an account or of the payer', async () => {
    const { g, at, pat, kim, add } = await family();
    const alone = /Kim Lee is a child and would be left without a guardian/;
    const patAt = `${at}/members/${pat.personId}`;
    expect((await reply(staff(g, 'PATCH', patAt, { role: 'adult' })))[1]).toMatch(alone);
    expect((await reply(staff(g, 'DELETE', patAt)))[1]).toMatch(alone);
    expect((await reply(staff(g, 'PATCH', patAt, { role: 'child' })))[1]).toMatch(/pays for this family/);
    expect((await reply(staff(g, 'PUT', `${at}/payer`, { payerId: kim })))[1]).toBe('Kim Lee is a child, and an adult has to pay');
    const ann = await named(g, 'Ann');
    expect((await reply(staff(g, 'POST', `${at}/members`, { personId: ann.personId, role: 'child' })))[1]).toMatch(/has an account of their own/);
    expect((await reply(staff(g, 'POST', '/families', { personId: ann.personId, role: 'adult', with: newChild('Max') })))[1]).toMatch(/without a guardian/);

    // With a second guardian the first can go.
    const sam = await add('Sam', 'guardian');
    expect((await staff(g, 'DELETE', patAt)).statusCode).toBe(204);
    expect(await w.ok(staff(g, 'GET', `/people/${kim}/family`))).toMatchObject({ payerId: null, people: [{ personId: sam.personId }, { personId: kim }] });
    // The last one left is in no family.
    expect((await staff(g, 'DELETE', `${at}/members/${kim}`)).statusCode).toBe(204);
    expect(await w.ok(staff(g, 'GET', `/people/${sam.personId}/family`))).toBeNull();
  });
});

describe('a guardian', () => {
  it('sees whom they act for and who pays; the others only see who pays', async () => {
    const { pat, kim, add } = await family();
    const ann = await add('Ann', 'adult');
    expect(await my(pat).ok('GET', '/family')).toEqual({ children: [{ personId: kim, firstName: 'Kim', lastName: 'Lee' }], payer: { name: 'Pat Lee', isMe: true } });
    // Asked while acting for the child, it still is about who is signed in.
    expect((await my(pat, kim).ok('GET', '/family')).children).toHaveLength(1);
    expect(await my(ann).ok('GET', '/family')).toEqual({ children: [], payer: { name: 'Pat Lee', isMe: false } });
  });

  it('books, checks in and cancels for the child, which leaves their own bookings alone', async () => {
    const { g, pat, kim } = await family();
    await w.ok(staff(g, 'POST', `/people/${kim}/subscriptions`, { requestId: randomUUID(), planId: (await plan(g)).id, payment: { type: 'manual' } }));
    const [soon, later] = [await w.addClass(g, 10), await w.addClass(g, 600)];
    const child = my(pat, kim);
    // The schedule tells what the child can book, not what the guardian can.
    expect((await child.ok('GET', `/class-sessions/${soon}`)).access.covered).toBe(true);
    expect((await my(pat).ok('GET', `/class-sessions/${soon}`)).access.covered).toBe(false);
    expect((await child.ok('POST', '/reservations', { sessionId: soon })).personId).toBe(kim);
    const second = await child.ok('POST', '/reservations', { sessionId: later });
    expect(await my(pat).ok('GET', '/reservations')).toEqual([]);
    // The child's booking is not the guardian's own to cancel.
    expect((await my(pat).send('DELETE', `/reservations/${second.id}`)).statusCode).toBe(404);
    expect((await child.ok('DELETE', `/reservations/${second.id}`)).status).toBe('canceled');
    expect((await child.ok('POST', '/checkins', { sessionId: soon })).personId).toBe(kim);
    expect(await child.ok('GET', '/checkins')).toHaveLength(1);
    expect(await my(pat).ok('GET', '/checkins')).toEqual([]);
  });

  it('shows a code for each of them, which ends with being the guardian', async () => {
    const { g, at, pat, kim, add } = await family({ payer: false });
    const sam = await add('Sam', 'guardian');
    const show = async (who: Member, about?: string) => memberCode(await my(who, about).ok('POST', '/checkin-code'), Date.now());
    const scan = (value: string) => staff(g, 'POST', '/checkins/scan', { value });
    const own = await show(pat);
    const childs = await show(pat, kim);
    expect((await w.ok(scan(childs))).firstName).toBe('Kim');
    expect((await w.ok(scan(own))).firstName).toBe('Pat');
    expect((await my(pat, kim).ok('POST', '/checkin-code')).id).toBe((await my(pat, kim).ok('POST', '/checkin-code')).id);

    const kept = await my(pat, kim).ok('POST', '/checkin-code');
    await w.ok(staff(g, 'PATCH', `${at}/members/${pat.personId}`, { role: 'adult' }));
    expect(await w.refusal(scan(memberCode(kept, Date.now() + 30_000)))).toEqual([403, 'code_unknown']);
    expect((await my(pat, kim).send('POST', '/checkin-code')).statusCode).toBe(404);
    expect((await w.ok(scan(await show(sam, kim)))).firstName).toBe('Kim');
  });

  it('asking for the code at the moment the child is taken out gets it or is refused, and is left with none', async () => {
    const { g, at, pat, kim } = await family();
    for (let round = 0; round < 12; round++) {
      const child = (await w.ok(staff(g, 'POST', `${at}/members`, newChild(`Max ${round}`)))).people.find((p: Json) => p.firstName === `Max ${round}`).personId;
      const asked = Array.from({ length: 4 }, () => my(pat, child).send('POST', '/checkin-code'));
      const [removed, ...codes] = await Promise.all([staff(g, 'DELETE', `${at}/members/${child}`), ...asked]);
      expect(removed!.statusCode).toBe(204);
      for (const code of codes) expect([200, 404]).toContain(code.statusCode);
      expect(await rows('select 1 from checkin_credentials where person_id = $1', [child])).toEqual([]);
    }
    expect((await my(pat, kim).send('POST', '/checkin-code')).statusCode).toBe(200);
  });

  it('cannot get the code of a child for a sign-in whose own code staff have revoked', async () => {
    const { g, pat, kim } = await family();
    const own = await my(pat).ok('POST', '/checkin-code');
    await w.ok(staff(g, 'DELETE', `/checkin-credentials/${own.id}`));
    expect(await w.refusal(my(pat, kim).send('POST', '/checkin-code'))).toEqual([403, 'code_revoked']);
  });

  it('decides whether other members see the child on leaderboards', async () => {
    const { pat, kim } = await family();
    expect((await my(pat).ok('GET', '/training')).showOnLeaderboards).toBe(true);
    expect((await my(pat, kim).ok('GET', '/training')).showOnLeaderboards).toBe(false);
    expect((await my(pat, kim).ok('PATCH', '/training', { showOnLeaderboards: true })).showOnLeaderboards).toBe(true);
  });

  it('keeps their own payment methods and message preferences while acting for the child', async () => {
    const { g, pat, kim } = await family();
    const id = await card(pat);
    expect((await my(pat, kim).ok('GET', '/payment-methods')).map((m: Json) => m.id)).toEqual([id]);
    await my(pat, kim).ok('PATCH', '/message-preferences', { serviceSms: false });
    expect((await my(pat).ok('GET', '/message-preferences')).serviceSms).toBe(false);
    expect(await w.ok(staff(g, 'GET', `/people/${kim}/payment-methods`))).toEqual([]);
  });
});

describe('waivers of a child', () => {
  it('are signed by a guardian, with both on record', async () => {
    const { g, at, pat, kim, add } = await family();
    const ann = await add('Ann', 'adult');
    const waiver = await w.addWaiver(g);
    const signature = { signedName: 'Pat Lee', version: 1 };
    const signed = await my(pat, kim).ok('POST', `/documents/${waiver.id}/sign`, signature);
    expect(signed).toMatchObject({ personId: kim, personName: 'Kim Lee', signedName: 'Pat Lee', byGuardian: true, guardianId: pat.personId });
    expect((await rows('select signed_by_user_id from signatures where id = $1', [signed.id]))[0]!.signed_by_user_id).toBe(pat.userId);
    expect((await my(pat, kim).send('POST', `/documents/${waiver.id}/sign`, signature)).statusCode).toBe(200);
    expect((await my(pat, kim).ok('GET', '/documents'))[0].signed).toBe(true);
    // It is not the guardian's own signature.
    expect((await my(pat).ok('GET', '/documents'))[0].signed).toBe(false);

    // At the front desk staff say which guardian signs. The child cannot, and neither can another adult.
    const next = await w.addWaiver(g);
    const atDesk = (personId: string, guardianId?: string) => reply(staff(g, 'POST', `/people/${personId}/documents/${next.id}/sign`, { ...signature, ...(guardianId ? { guardianId } : {}) }));
    const byGuardian = [409, 'Kim Lee is a child, so a guardian signs: Pat Lee'];
    expect(await atDesk(kim)).toEqual(byGuardian);
    expect(await atDesk(kim, ann.personId)).toEqual(byGuardian);
    expect(await atDesk(ann.personId, pat.personId)).toEqual([409, 'Ann Lee is not a child in a family and signs for themselves']);
    expect((await atDesk(kim, pat.personId))[0]).toBe(201);
    expect((await staff(g, 'DELETE', `${at}/members/${ann.personId}`)).statusCode).toBe(204);
  });

  it('are asked of the guardian by email', async () => {
    const { g, pat, kim } = await family();
    await rows("update people set status = 'active' where id = $1", [kim]);
    await w.addWaiver(g);
    await h.processEvents(g.orgId);
    const sent = await rows("select person_id, recipient, subject, body_text from messages where org_id = $1 and template_key = 'document.to_sign' order by subject", [g.orgId]);
    expect(sent.map((m) => [m.person_id, m.recipient])).toEqual([[pat.personId, pat.email], [pat.personId, pat.email]]);
    expect(sent.filter((m) => m.subject.startsWith('Kim: ') && m.body_text.startsWith('About Kim Lee:'))).toHaveLength(1);
  });
});

describe('the one who pays', () => {
  it('buys for the child with their own method, and gets the invoice and the receipt', async () => {
    const { g, pat, kim, add } = await family();
    const ann = await add('Ann', 'adult');
    const method = await card(pat);
    const { subscription, invoice } = await my(pat, kim).ok('POST', '/subscriptions', buying((await plan(g)).id, method));
    expect(subscription).toMatchObject({ personId: kim, personName: 'Kim Lee', status: 'active', paymentMethodId: method, paidBy: { personId: pat.personId, name: 'Pat Lee' } });
    expect(invoice).toMatchObject({ personId: kim, personName: 'Kim Lee', payer: { personId: pat.personId, name: 'Pat Lee' }, status: 'paid' });

    expect((await my(pat).ok('GET', '/invoices')).map((i: Json) => i.id)).toEqual([invoice.id]);
    expect((await my(pat).ok('GET', `/invoices/${invoice.id}`)).personName).toBe('Kim Lee');
    expect((await my(pat, kim).ok('GET', '/invoices')).map((i: Json) => i.id)).toEqual([invoice.id]);
    expect((await w.ok(staff(g, 'GET', `/people/${pat.personId}/invoices`))).map((i: Json) => i.id)).toEqual([invoice.id]);
    // Nobody else in the family sees any of it.
    expect(await my(ann).ok('GET', '/invoices')).toEqual([]);
    expect((await my(ann).send('GET', `/invoices/${invoice.id}`)).statusCode).toBe(404);
    expect(await my(ann).ok('GET', '/paid-memberships')).toEqual([]);

    await h.processEvents(g.orgId);
    const [receipt] = await rows("select person_id, recipient, subject from messages where org_id = $1 and template_key = 'billing.receipt'", [g.orgId]);
    expect(receipt).toMatchObject({ person_id: pat.personId, recipient: pat.email, subject: expect.stringMatching(/^Kim: Receipt/) });
  });

  it('sees when a membership they pay for is on hold but not why, and cannot start or end the hold', async () => {
    const { g, pat, kim, add } = await family();
    await w.ok(staff(g, 'PATCH', '/billing-settings', { memberHolds: 'start' }));
    const ann = await add('Ann', 'adult');
    const { id: planId } = await plan(g);
    const method = await card(pat);
    const { subscription } = await w.ok(sell(g, ann.personId, planId, method));
    const holds = `/subscriptions/${subscription.id}/holds`;
    const today = localDate(new Date(), subscription.timezone);
    const body = { requestId: randomUUID(), startsOn: today, endsOn: addDays(today, 10), reason: 'injury', note: 'My knee' };
    expect((await my(pat).send('POST', holds, body)).statusCode).toBe(404);
    const { hold } = await my(ann).ok('POST', holds, body);
    expect(hold).toMatchObject({ reason: 'injury', note: 'My knee' });

    expect((await my(pat).ok('GET', '/paid-memberships'))[0].hold).toMatchObject({ id: hold.id, endsAt: hold.endsAt, reason: null, note: null });
    // Nor does the answer to a change they may make tell them, whoever they act for at that moment.
    for (const as of [my(pat), my(pat, kim)]) {
      expect((await as.ok('POST', `/subscriptions/${subscription.id}/cancel`, { atPeriodEnd: true })).hold).toMatchObject({ reason: null, note: null });
      expect((await as.ok('POST', `/subscriptions/${subscription.id}/resume`)).hold).toMatchObject({ reason: null, note: null });
      expect((await as.ok('PUT', `/subscriptions/${subscription.id}/payment-method`, { paymentMethodId: method })).hold).toMatchObject({ reason: null, note: null });
    }
    expect((await my(pat).send('POST', `/holds/${hold.id}/end`)).statusCode).toBe(404);
    expect((await my(ann).ok('GET', '/subscriptions'))[0].hold.reason).toBe('injury');

    // For their child a guardian does all of it.
    const { subscription: kims } = await w.ok(sell(g, kim, planId, method));
    const own = await my(pat, kim).ok('POST', `/subscriptions/${kims.id}/holds`, { ...body, requestId: randomUUID() });
    expect(own.hold.reason).toBe('injury');
    expect((await my(pat, kim).ok('POST', `/holds/${own.hold.id}/end`)).hold).toBeNull();
  });

  it('is charged for a change of plan, and both hear of it', async () => {
    const { g, pat, kim, add } = await family();
    const ann = await add('Ann', 'adult');
    const [basic, plus] = [await plan(g), await plan(g, { name: 'Plus', priceAmount: 12000, intervalCount: 2 })];
    const method = await card(pat);
    const change = async (personId: string) => {
      const { subscription } = await w.ok(sell(g, personId, basic.id, method));
      const path = `/subscriptions/${subscription.id}`;
      const { amount, payBackAmount } = await w.ok(staff(g, 'GET', `${path}/plan-switch-preview?planId=${plus.id}&timing=now`));
      expect(amount).toBeGreaterThan(0);
      const body = { requestId: randomUUID(), planId: plus.id, timing: 'now', expectedAmount: amount, expectedPayBackAmount: payBackAmount, payment: { type: 'method', paymentMethodId: method } };
      await w.ok(staff(g, 'POST', `${path}/plan-switch`, body));
      const [bill] = await rows('select amount, payer_id, status from invoices where subscription_id = $1 order by period_start desc limit 1', [subscription.id]);
      expect(bill).toEqual({ amount, payer_id: pat.personId, status: 'paid' });
    };
    await change(ann.personId);
    await change(kim);
    await h.processEvents(g.orgId);
    const told = await rows("select recipient, subject from messages where org_id = $1 and template_key = 'billing.plan_changed' order by subject", [g.orgId]);
    expect(told.map((m) => [m.recipient, m.subject.split(':')[0]])).toEqual(expect.arrayContaining([[pat.email, 'Ann'], [pat.email, 'Kim'], [ann.email, expect.not.stringMatching(/^Ann/)]]));
    expect(told).toHaveLength(3);
  });

  it('is the only member who changes a plan they pay for, and both hear of it', async () => {
    const { g, pat, kim, add } = await family();
    await w.ok(staff(g, 'PATCH', '/billing-settings', { memberPlanChanges: 'now' }));
    const [ann, gus] = [await add('Ann', 'adult'), await add('Gus', 'guardian')];
    const [basic, plus] = [await plan(g, { membersMayChoose: true }), await plan(g, { name: 'Plus', priceAmount: 12000, classTypeIds: [], membersMayChoose: true })];
    const method = await card(pat);
    const pathOf = (id: string) => `/subscriptions/${id}/plan-switch`;
    const quote = (as: ReturnType<typeof my>, id: string, timing: string) => as.send('GET', `${pathOf(id)}-preview?planId=${plus.id}&timing=${timing}`);
    const body = (extra: object = {}) => ({ requestId: randomUUID(), planId: plus.id, timing: 'renewal', expectedAmount: 12000, expectedCredits: null, ...extra });
    const { id } = (await w.ok(sell(g, ann.personId, basic.id, method))).subscription;

    const no = [403, 'Pat Lee pays for this membership, so only they or the gym can change its plan'];
    expect(await reply(quote(my(ann), id, 'renewal'))).toEqual(no);
    expect(await reply(my(ann).send('POST', pathOf(id), body()))).toEqual(no);
    expect((await my(gus).send('POST', pathOf(id), body())).statusCode).toBe(404);
    const planned = await my(pat).ok('POST', pathOf(id), body());
    expect(planned).toMatchObject({ personId: ann.personId, nextPlan: { name: 'Plus', byMember: true } });
    // Withdrawing it would raise or lower what Pat pays just the same.
    expect(await reply(my(ann).send('DELETE', pathOf(id)))).toEqual(no);
    expect((await my(pat).ok('DELETE', pathOf(id))).nextPlan).toBeNull();
    await my(pat).ok('POST', pathOf(id), body());

    // What Ann has booked stands in the way of a change at once. Pat is not told that this is why.
    await my(pat).ok('DELETE', pathOf(id));
    await my(ann).ok('POST', '/reservations', { sessionId: await w.addClass(g, 2 * 24 * 60) });
    const hidden = await quote(my(pat), id, 'now');
    expect(hidden.statusCode).toBe(409);
    expect(hidden.json().error).toEqual({ code: 'conflict', message: 'The plan cannot change to Plus at once. Change it when the membership renews, or ask the gym' });

    // Once Ann pays, it is up to Ann.
    await my(ann).ok('PUT', `/subscriptions/${id}/payment-method`, { paymentMethodId: await card(ann) });
    expect((await my(pat).send('POST', pathOf(id), body())).statusCode).toBe(404);
    expect((await my(ann).ok('POST', pathOf(id), body())).nextPlan.name).toBe('Plus');

    // For a child it takes the guardian who pays, also when that is at the front desk.
    const { subscription: kims } = await w.ok(sell(g, kim, basic.id, method));
    const cash = await w.ok(staff(g, 'POST', `/people/${kim}/subscriptions`, { requestId: randomUUID(), planId: basic.id, payment: { type: 'manual' } }));
    for (const sub of [kims, cash.subscription]) {
      expect(await reply(quote(my(gus, kim), sub.id, 'renewal'))).toEqual(no);
      expect(await reply(my(gus, kim).send('POST', pathOf(sub.id), body()))).toEqual(no);
    }
    const now = await my(pat, kim).ok('GET', `${pathOf(kims.id)}-preview?planId=${plus.id}&timing=now`);
    const changed = await my(pat, kim).ok('POST', pathOf(kims.id), body({ timing: 'now', expectedAmount: now.amount, payment: { type: 'method', paymentMethodId: method } }));
    expect(changed).toMatchObject({ planName: 'Plus', planChange: { fromPlanName: 'Unlimited', byMember: true } });
    const [bill] = await rows('select amount, payer_id from invoices where subscription_id = $1 order by period_start desc limit 1', [kims.id]);
    expect(bill).toEqual({ amount: 3000, payer_id: pat.personId });

    await h.processEvents(g.orgId);
    const told = await rows("select recipient, subject, body_text from messages where org_id = $1 and template_key like 'billing.plan_change%' order by created_at", [g.orgId]);
    const to = (who: Member) => told.filter((m) => m.recipient === who.email).map((m) => m.subject);
    expect(to(pat)).toEqual(['Kim: You are now on Plus']);
    expect(to(ann)).toEqual(['Your membership changes to Plus']);
    expect(told.find((m) => m.subject === 'Kim Lee changes to Plus')!.body_text).toContain('made this change.');
  });

  it('is told with the member when they plan a change for them', async () => {
    const { g, pat, add } = await family();
    await w.ok(staff(g, 'PATCH', '/billing-settings', { memberPlanChanges: 'renewal' }));
    const ann = await add('Ann', 'adult');
    const plus = await plan(g, { name: 'Plus', priceAmount: 12000, membersMayChoose: true });
    const { subscription } = await w.ok(sell(g, ann.personId, (await plan(g)).id, await card(pat)));
    await my(pat).ok('POST', `/subscriptions/${subscription.id}/plan-switch`, { requestId: randomUUID(), planId: plus.id, timing: 'renewal', expectedAmount: 12000, expectedCredits: null });
    await h.processEvents(g.orgId);
    const told = await rows("select recipient, subject from messages where org_id = $1 and template_key = 'billing.plan_change_planned' order by subject", [g.orgId]);
    expect(told).toEqual([{ recipient: pat.email, subject: 'Ann: Your membership changes to Plus' }, { recipient: ann.email, subject: 'Your membership changes to Plus' }]);
  });

  it('is charged for renewals of another adult too, and can change the method or cancel', async () => {
    const { g, pat, add } = await family();
    const ann = await add('Ann', 'adult');
    const method = await card(pat);
    const sold = await w.ok(sell(g, ann.personId, (await plan(g)).id, method));
    const id = sold.subscription.id as string;
    expect(await my(pat).ok('GET', '/paid-memberships')).toMatchObject([{ id, personName: 'Ann Lee' }]);
    expect((await my(ann).ok('GET', '/subscriptions'))[0]).toMatchObject({ id, paidBy: { name: 'Pat Lee' } });
    // Being billed for someone gives no look at anything else of theirs.
    expect((await my(pat, ann.personId).send('GET', '/reservations')).statusCode).toBe(404);

    await rows('update payment_methods set provider_method_id = $2 where id = $1', [method, FAKE_METHODS.decline]);
    await makeDue(id);
    await h.runJob('billing.renewals');
    expect(await my(pat).ok('GET', '/paid-memberships')).toMatchObject([{ id, status: 'past_due' }]);
    await h.processEvents(g.orgId);
    const failed = await rows("select recipient, subject from messages where org_id = $1 and template_key = 'billing.payment_failed'", [g.orgId]);
    expect(failed).toEqual([{ recipient: pat.email, subject: expect.stringMatching(/^Ann: /) }]);

    const better = await card(pat);
    expect(await my(pat).ok('PUT', `/subscriptions/${id}/payment-method`, { paymentMethodId: better })).toMatchObject({ status: 'active', paymentMethodId: better });
    const renewal = await rows('select payer_id, status from invoices where subscription_id = $1 order by period_start desc limit 1', [id]);
    expect(renewal).toEqual([{ payer_id: pat.personId, status: 'paid' }]);
    expect((await my(pat).ok('POST', `/subscriptions/${id}/cancel`, { atPeriodEnd: true })).cancelAtPeriodEnd).toBe(true);
    expect((await my(ann).ok('POST', `/subscriptions/${id}/resume`)).cancelAtPeriodEnd).toBe(false);

    // Once Ann pays, the membership is none of Pat's business, and neither are its invoices.
    const anns = await card(ann);
    expect((await my(ann).ok('PUT', `/subscriptions/${id}/payment-method`, { paymentMethodId: anns })).paidBy).toBeNull();
    expect((await my(pat).send('POST', `/subscriptions/${id}/cancel`, { atPeriodEnd: true })).statusCode).toBe(404);
    await makeDue(id);
    await h.runJob('billing.renewals');
    expect(await my(ann).ok('GET', '/invoices')).toHaveLength(3);
    expect(await my(pat).ok('GET', '/invoices')).toHaveLength(2);
  });

  it('is told whose membership ended when their method keeps failing, not that it was theirs', async () => {
    const { g, pat, kim } = await family();
    const method = await card(pat);
    const { subscription } = await w.ok(sell(g, kim, (await plan(g)).id, method));
    await rows('update payment_methods set provider_method_id = $2 where id = $1', [method, FAKE_METHODS.decline]);
    await makeDue(subscription.id);
    await h.runJob('billing.renewals');
    for (const days of [4, 10, 18]) await h.runJob('billing.retries', new Date(Date.now() + days * DAY));
    await h.processEvents(g.orgId);
    const told = await rows("select subject, body_text from messages where org_id = $1 and template_key = 'billing.payment_failed' order by created_at", [g.orgId]);
    expect(told).toHaveLength(4);
    expect(told[3]).toMatchObject({ subject: expect.stringMatching(/^Kim: /), body_text: expect.stringContaining('and the membership has ended.') });
  });

  it('failing for good also tells the adult whose membership ended, with nothing about the payment', async () => {
    const { g, pat, kim, add } = await family();
    const ann = await add('Ann', 'adult');
    const { id: planId } = await plan(g);
    const [method, anns] = [await card(pat), await card(ann)];
    // Pat pays for Ann and Kim; Ann has another one of their own, which ends the same way.
    const sold = await Promise.all([[ann.personId, method], [kim, method], [ann.personId, anns]].map(([personId, m]) => w.ok(sell(g, personId!, planId, m!))));
    await rows('update payment_methods set provider_method_id = $2 where id = any($1)', [[method, anns], FAKE_METHODS.decline]);
    for (const { subscription } of sold) await makeDue(subscription.id);
    await h.runJob('billing.renewals');
    for (const days of [4, 10, 18]) await h.runJob('billing.retries', new Date(Date.now() + days * DAY));
    await h.processEvents(g.orgId);
    const told = await rows("select recipient, subject, body_text from messages where org_id = $1 and template_key = 'billing.membership_ended'", [g.orgId]);
    expect(told).toEqual([{ recipient: ann.email, subject: 'Your Unlimited membership has ended', body_text: expect.stringContaining('because it was not paid for') }]);
    expect(told[0]!.body_text).not.toMatch(/Pat|card|declined|\$|90\.00/);
  });

  it('is the only one whose method can be used for others, and only by themselves or by staff', async () => {
    const { g, pat, kim, add } = await family();
    const [ann, sam] = [await add('Ann', 'adult'), await add('Sam', 'guardian')];
    const [pats, sams, anns] = [await card(pat), await card(sam), await card(ann)];
    const planId = (await plan(g)).id;
    const unknown = [400, 'Unknown payment method'];
    // Ann and Sam cannot spend Pat's money, not even a guardian for the child.
    expect(await reply(my(ann).send('POST', '/subscriptions', buying(planId, pats)))).toEqual(unknown);
    expect(await reply(my(sam, kim).send('POST', '/subscriptions', buying(planId, pats)))).toEqual(unknown);
    expect(await reply(my(sam, kim).send('POST', '/subscriptions', buying(planId, sams)))).toEqual([403, expect.stringMatching(/not the one who pays/)]);
    expect(await reply(sell(g, kim, planId, sams))).toEqual(unknown);
    expect(await reply(sell(g, pat.personId, planId, anns))).toEqual(unknown);
    const own = await my(ann).ok('POST', '/subscriptions', buying(planId, anns));
    expect((await my(ann).send('PUT', `/subscriptions/${own.subscription.id}/payment-method`, { paymentMethodId: pats })).statusCode).toBe(404);
    expect((await my(pat).send('PUT', `/subscriptions/${own.subscription.id}/payment-method`, { paymentMethodId: pats })).statusCode).toBe(404);
    expect((await w.ok(staff(g, 'PUT', `/subscriptions/${own.subscription.id}/payment-method`, { paymentMethodId: pats }))).paidBy.name).toBe('Pat Lee');
  });

  it('keeps a method that others are billed to', async () => {
    const { g, pat, kim } = await family();
    const method = await card(pat);
    await w.ok(sell(g, kim, (await plan(g)).id, method));
    expect((await my(pat).send('DELETE', `/payment-methods/${method}`)).statusCode).toBe(409);
  });

  it('pays with their method for an appointment of the child, and for not coming', async () => {
    const appointments = appointmentWorld(h);
    const g = await appointments.gym({ noShowFeeAmount: 2000 });
    const [pat, other] = [await g.member(), await g.member()];
    const made = await w.ok(staff(g.owner, 'POST', '/families', { personId: pat.personId, role: 'guardian', with: newChild('Kim') }));
    const kim = made.people[1].personId as string;
    await w.ok(staff(g.owner, 'PUT', `/families/${made.id}/payer`, { payerId: pat.personId }));
    const [pats, others] = [await pat.card(), await other.card()];
    const book = (paymentMethodId: string) => my(pat, kim).send('POST', '/appointments', { ...g.place(appointments.at(3, '10:00')), payment: { type: 'method', paymentMethodId } });
    expect((await book(others)).statusCode).toBe(400);
    const booked = await w.ok(book(pats));
    expect(await rows('select b.person_id, i.payer_id from appointment_bookings b join invoices i on i.id = b.invoice_id where b.id = $1', [booked.id])).toEqual([
      { person_id: kim, payer_id: pat.personId },
    ]);
    // Out of the family, a fee must not go to a method of somebody who no longer pays.
    expect((await staff(g.owner, 'DELETE', `/families/${made.id}/members/${kim}`)).statusCode).toBe(204);
    expect(await rows('select payment_method_id from appointment_bookings where id = $1', [booked.id])).toEqual([{ payment_method_id: null }]);
  });

  it('is asked for what a child owes even when no method was chosen', async () => {
    const { g, pat, kim, add } = await family();
    const ann = await add('Ann', 'adult');
    const planId = (await plan(g)).id;
    const manual = (personId: string) => w.ok(staff(g, 'POST', `/people/${personId}/subscriptions`, { requestId: randomUUID(), planId, payment: { type: 'manual' } }));
    expect((await manual(kim)).invoice.payer.name).toBe('Pat Lee');
    expect((await manual(ann.personId)).invoice.payer).toBeNull();
    expect((await manual(pat.personId)).invoice.payer).toBeNull();

    // An open invoice without a method of its own is charged to the payer's usual one.
    await card(pat);
    const [due] = await rows('select id from subscriptions where person_id = $1', [kim]);
    await makeDue(due!.id);
    await h.runJob('billing.renewals');
    const [open] = await rows("select id, payer_id from invoices where person_id = $1 and status = 'open'", [kim]);
    expect(open!.payer_id).toBe(pat.personId);
  });
});

describe('leaving and changing who pays', () => {
  it('is refused while a membership is charged to the payer, and possible once it is not', async () => {
    const { g, at, pat, kim, add } = await family();
    const ann = await add('Ann', 'adult');
    const method = await card(pat);
    const planId = (await plan(g)).id;
    const kims = (await w.ok(sell(g, kim, planId, method))).subscription.id;
    const anns = (await w.ok(sell(g, ann.personId, planId, method))).subscription.id;
    const leave = (personId: string) => reply(staff(g, 'DELETE', `${at}/members/${personId}`));
    expect(await leave(kim)).toEqual([409, expect.stringContaining('Kim Lee (Unlimited)')]);
    const sam = await add('Sam', 'guardian');
    const both = [409, expect.stringMatching(/Kim Lee \(Unlimited\).*Ann Lee \(Unlimited\)|Ann Lee \(Unlimited\).*Kim Lee \(Unlimited\)/)];
    expect(await leave(pat.personId)).toEqual(both);
    expect(await reply(staff(g, 'PUT', `${at}/payer`, { payerId: null }))).toEqual(both);
    expect(await reply(staff(g, 'PUT', `${at}/payer`, { payerId: sam.personId }))).toEqual([409, expect.stringMatching(/^Sam Lee has no saved payment method/)]);
    expect([await methodOf(kims), await methodOf(anns)]).toEqual([method, method]);

    // A membership that is ending is not charged again, so it does not keep anyone.
    await my(ann).ok('POST', `/subscriptions/${anns}/cancel`, { atPeriodEnd: true });
    expect((await staff(g, 'DELETE', `${at}/members/${ann.personId}`)).statusCode).toBe(204);
    expect(await my(ann).ok('GET', '/subscriptions')).toMatchObject([{ id: anns, status: 'active', paymentMethodId: null }]);

    // A new payer takes over what is still to be charged, and what is owed.
    await rows("update invoices set status = 'open', paid_at = null where subscription_id = $1", [kims]);
    const sams = await card(sam);
    expect((await w.ok(staff(g, 'PUT', `${at}/payer`, { payerId: sam.personId }))).payerId).toBe(sam.personId);
    expect(await methodOf(kims)).toBe(sams);
    expect(await rows('select payer_id from invoices where subscription_id = $1', [kims])).toEqual([{ payer_id: sam.personId }]);
    expect((await staff(g, 'DELETE', `${at}/members/${pat.personId}`)).statusCode).toBe(204);
    expect((await my(pat).send('DELETE', `/payment-methods/${method}`)).statusCode).toBe(204);
  });

  it('never leaves a membership with the method of someone who no longer pays, however close a sale and a removal are', async () => {
    const { g, at, pat, kim, add } = await family();
    await add('Sam', 'guardian');
    const method = await card(pat);
    const planId = (await plan(g)).id;
    const [sold, removed] = await Promise.all([sell(g, kim, planId, method), staff(g, 'DELETE', `${at}/members/${pat.personId}`)]);
    const stillPays = (await w.ok(staff(g, 'GET', `/people/${kim}/family`))).payerId === pat.personId;
    expect([sold.statusCode, removed.statusCode, stillPays]).toEqual(stillPays ? [201, 409, true] : [400, 204, false]);
  });
});

describe('a child who comes of age', () => {
  it('is on their own at once, signs again, and can have an account; the payer goes on paying', async () => {
    const { g, at, pat, kim } = await family();
    const waiver = await w.addWaiver(g);
    await my(pat, kim).ok('POST', `/documents/${waiver.id}/sign`, { signedName: 'Pat Lee', version: 1 });
    const method = await card(pat);
    const bought = await my(pat, kim).ok('POST', '/subscriptions', buying((await plan(g)).id, method));
    const sessionId = await w.addClass(g, 600);
    await w.ok(staff(g, 'PATCH', `/people/${kim}`, { email: `kim-${randomUUID()}@example.com` }));
    expect((await reply(staff(g, 'POST', `/people/${kim}/invite`)))[1]).toMatch(/Kim is a child in a family/);

    await w.ok(staff(g, 'PATCH', `${at}/members/${kim}`, { role: 'adult' }));
    expect((await my(pat, kim).send('GET', '/reservations')).statusCode).toBe(404);
    expect((await my(pat).ok('GET', '/family')).children).toEqual([]);

    const invite = await w.ok(staff(g, 'POST', `/people/${kim}/invite`));
    const { email } = await w.ok(staff(g, 'GET', `/people/${kim}`));
    const joined = await w.ok(
      h.app.inject({ method: 'POST', url: `/v1/public/orgs/${g.slug}/join`, payload: { email, password: 'kims own long password', firstName: 'Kim', lastName: 'Lee', inviteCode: invite.code } }),
    );
    const grown = { userId: joined.user.id, orgId: g.orgId, token: joined.token, headers: { authorization: `Bearer ${joined.token}` } };
    expect((await my(grown).ok('GET', '/subscriptions'))[0]).toMatchObject({ id: bought.subscription.id, status: 'active', paidBy: { name: 'Pat Lee' } });
    expect((await my(grown).ok('GET', '/documents'))[0].signed).toBe(false);
    expect(await w.refusal(my(grown).send('POST', '/reservations', { sessionId }))).toEqual([403, 'waiver_required']);
    expect(await my(grown).ok('POST', `/documents/${waiver.id}/sign`, { signedName: 'Kim Lee', version: 1 })).toMatchObject({ byGuardian: false, signedName: 'Kim Lee' });
    expect((await my(grown).ok('POST', '/reservations', { sessionId })).status).toBe('booked');
    // Both signatures stay on record.
    expect(await w.ok(staff(g, 'GET', `/people/${kim}/signatures`))).toHaveLength(2);
    expect((await reply(staff(g, 'PATCH', `${at}/members/${kim}`, { role: 'child' })))[1]).toMatch(/has an account of their own/);
  });

  it('cannot use an invite from before they were a child', async () => {
    const { g, at } = await family();
    const email = `max-${randomUUID()}@example.com`;
    const max = await w.ok(staff(g, 'POST', '/people', { firstName: 'Max', lastName: 'Lee', email }));
    const invite = await w.ok(staff(g, 'POST', `/people/${max.id}/invite`));
    await w.ok(staff(g, 'POST', `${at}/members`, { personId: max.id, role: 'child' }));
    const join = h.app.inject({ method: 'POST', url: `/v1/public/orgs/${g.slug}/join`, payload: { email, password: 'some long password', firstName: 'Max', lastName: 'Lee', inviteCode: invite.code } });
    expect((await join).statusCode).toBe(409);
  });
});

describe('messages', () => {
  const enable = (g: Gym, key: string) => w.ok(staff(g, 'PATCH', `/message-templates/${key}`, { enabled: true }));
  const messages = (g: Gym, key: string) => rows('select person_id, channel, recipient, status, detail, subject, body_text from messages where org_id = $1 and template_key = $2', [g.orgId, key]);

  it('about a child go to the guardian who can be reached, the payer first, never to the child', async () => {
    const { g, pat, kim, add } = await family({ payer: false });
    const sam = await add('Sam', 'guardian');
    await enable(g, 'booking.confirmed');
    await rows("update people set email = 'kid@example.com' where id = $1", [kim]);
    await w.ok(staff(g, 'POST', `/people/${kim}/subscriptions`, { requestId: randomUUID(), planId: (await plan(g)).id, payment: { type: 'manual' } }));
    const book = async () => my(pat, kim).ok('POST', '/reservations', { sessionId: await w.addClass(g, 600) });
    await book();
    await h.processEvents(g.orgId);
    expect(await messages(g, 'booking.confirmed')).toMatchObject([{ person_id: pat.personId, recipient: pat.email, subject: expect.stringMatching(/^Kim: /) }]);

    await rows('update people set email = null where id = $1', [pat.personId]);
    await book();
    await h.processEvents(g.orgId);
    expect((await messages(g, 'booking.confirmed')).map((m) => m.recipient).sort()).toEqual([pat.email, sam.email].sort());
  });

  it('remind the payer of a renewal, and leave children out of broadcasts', async () => {
    const { g, pat, kim } = await family();
    const method = await card(pat);
    const { subscription } = await my(pat, kim).ok('POST', '/subscriptions', buying((await plan(g, { intervalUnit: 'year' })).id, method));
    await enable(g, 'billing.renewal_reminder');
    await h.runJob('messages.renewal-reminders', new Date(Date.parse(subscription.currentPeriodEnd) - 2 * DAY));
    expect(await messages(g, 'billing.renewal_reminder')).toMatchObject([{ recipient: pat.email, subject: expect.stringMatching(/^Kim: /) }]);

    await rows("update people set email = 'kid@example.com' where id = $1", [kim]);
    const preview = await w.ok(staff(g, 'POST', '/broadcasts/audience', { channel: 'email', filter: {} }));
    expect(preview.skipped).toContainEqual({ reason: 'A child in a family. Guardians get messages of their own', count: 1 });
  });
});

it('finds a child at the kiosk by the phone number of a guardian', async () => {
  const { g, pat, add } = await family();
  await add('Ann', 'adult');
  await rows("update people set phone = '+1 555 010 4321' where id = $1", [pat.personId]);
  const kiosk = await w.kiosk(g);
  expect((await w.ok(kiosk.lookup('Kim', '4321'))).firstName).toBe('Kim');
  expect((await kiosk.lookup('Ann', '4321')).statusCode).toBe(404);
});

/** Do `change` while a renewal has the membership locked, which then needs the person for its invoice. */
async function duringRenewal(subscriptionId: string, personId: string, change: () => ReturnType<typeof staff>) {
  const renewal = await h.db.pool.connect();
  try {
    await renewal.query('begin');
    await renewal.query('select 1 from subscriptions where id = $1 for update', [subscriptionId]);
    const { pid } = (await renewal.query('select pg_backend_pid() as pid')).rows[0];
    const changing = Promise.resolve(change());
    await expect.poll(() => rows('select 1 from pg_stat_activity where $1 = any(pg_blocking_pids(pid))', [pid])).toHaveLength(1);
    // What the foreign key of the invoice takes. If the change held the person, each would wait for the other.
    await renewal.query('select 1 from people where id = $1 for key share nowait', [personId]);
    await renewal.query('commit');
    return await changing;
  } finally {
    await renewal.query('rollback');
    renewal.release();
  }
}

describe('a family changed while a membership renews', () => {
  it('waits for the renewal without holding it up', async () => {
    const { g, at, pat, add } = await family();
    const [ann, method] = [await add('Ann', 'adult'), await card(pat)];
    await card(ann);
    const { subscription } = await w.ok(sell(g, ann.personId, (await plan(g)).id, method));
    const id = subscription.id as string;
    expect((await duringRenewal(id, ann.personId, () => staff(g, 'PUT', `${at}/payer`, { payerId: ann.personId }))).statusCode).toBe(200);
    await w.ok(staff(g, 'PUT', `${at}/payer`, { payerId: pat.personId }));
    await w.ok(staff(g, 'PUT', `/subscriptions/${id}/payment-method`, { paymentMethodId: method }));
    await w.ok(staff(g, 'POST', `/subscriptions/${id}/cancel`, { atPeriodEnd: true }));
    expect((await duringRenewal(id, ann.personId, () => staff(g, 'DELETE', `${at}/members/${ann.personId}`))).statusCode).toBe(204);
  });
});

it('a card that is removed as it is chosen is refused, for one membership and for the whole family', async () => {
  const { g, at, pat, add } = await family();
  const [ann, first] = [await add('Ann', 'adult'), await card(pat)];
  const { subscription } = await w.ok(sell(g, ann.personId, (await plan(g)).id, first));
  const whileRemoving = async (methodId: string, choose: () => ReturnType<typeof staff>) => {
    const removal = await h.db.pool.connect();
    try {
      await removal.query('begin');
      const { pid } = (await removal.query('select pg_backend_pid() as pid')).rows[0];
      await removal.query('delete from payment_methods where id = $1', [methodId]);
      const choosing = reply(choose());
      await expect.poll(() => rows('select 1 from pg_stat_activity where $1 = any(pg_blocking_pids(pid))', [pid])).toHaveLength(1);
      await removal.query('commit');
      return await choosing;
    } finally {
      await removal.query('rollback');
      removal.release();
    }
  };
  const second = await card(pat, FAKE_METHODS.decline);
  expect(await whileRemoving(second, () => staff(g, 'PUT', `/subscriptions/${subscription.id}/payment-method`, { paymentMethodId: second }))).toEqual([404, 'Payment method not found']);
  const theirs = await card(ann);
  const [status, message] = await whileRemoving(theirs, () => staff(g, 'PUT', `${at}/payer`, { payerId: ann.personId }));
  expect([status, message]).toEqual([409, expect.stringContaining('Ann Lee has no saved payment method')]);
  expect(await methodOf(subscription.id)).toBe(first);
});
