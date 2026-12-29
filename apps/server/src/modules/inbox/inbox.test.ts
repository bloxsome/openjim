import { randomBytes, randomUUID } from 'node:crypto';
import { FakeEmailProvider, type FakeReceivedEmail, type InboundSms, type MessagingWebhookRequest } from '@openjim/provider-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addMemberWithAccount, addStaff, registerOwner, startHarness, unique, whileLocked, type Actor, type Harness } from '../../test/harness.js';
import { replyAddress } from './inbound.js';
import { withoutQuote } from './thread.js';

/** An email account a gym connects with its own key. */
class OwnEmail extends FakeEmailProvider {
  override readonly id = 'own-email';
  readonly credentialFields = [{ key: 'apiKey', label: 'API key', secret: true }];
}

let h: Harness;
let own: OwnEmail;
beforeAll(async () => {
  own = new OwnEmail('own-secret');
  h = await startHarness({ messagingProviders: [own], env: { SECRETS_KEY: randomBytes(32).toString('base64') } });
});
afterAll(() => h.close());

type Json = Record<string, any>;
type Member = Actor & { personId: string; email: string };
const rows = async (sql: string, params: unknown[] = []): Promise<Json[]> => (await h.db.pool.query(sql, params)).rows;

const send = (who: Actor, method: string, url: string, payload?: object, about?: string) =>
  h.app.inject({ method: method as 'GET', url: `/v1${url}`, headers: { ...who.headers, ...(about ? { 'x-person-id': about } : {}) }, ...(payload ? { payload } : {}) });
const call = (who: Actor, method: string, path: string, payload?: object) => send(who, method, `/orgs/${who.orgId}${path}`, payload);
const my = (who: Actor, method: string, path = '', payload?: object, about?: string) => send(who, method, `/my/orgs/${who.orgId}/conversation${path}`, payload, about);
async function ok(res: ReturnType<typeof call>): Promise<any> {
  const { statusCode, body } = await res;
  expect(statusCode, body).toBeLessThan(300);
  return body ? JSON.parse(body) : undefined;
}
const refusal = async (res: ReturnType<typeof call>) => {
  const answer = await res;
  return [answer.statusCode, answer.json().error?.message] as const;
};

const webhook = async (path: string, signed: MessagingWebhookRequest) => {
  const res = await h.app.inject({ method: 'POST', url: `/v1/webhooks/${path}`, headers: { 'content-type': 'application/json', ...(signed.headers as Record<string, string>) }, payload: signed.rawBody });
  return res.statusCode;
};
const sms = (from: string, body: string, more: Partial<InboundSms> = {}) => h.sms.signWebhook([{ type: 'inbound', providerMessageId: randomUUID(), from, to: '+15559990000', body, ...more }]);
/** A text to the gym's own number. */
const text = async (gym: Actor, from: string, body: string, more?: Partial<InboundSms>) => expect(await webhook(`sms/fake-sms/${gym.orgId}`, sms(from, body, more))).toBe(204);
let digits = 1_000_000 + Math.floor(Math.random() * 8_000_000);
const number = () => `+1555${++digits}`;

/** Quiet hours off, so that these tests do not depend on the time of day. */
async function gymWith(settings: object = {}) {
  const gym = await registerOwner(h);
  await ok(call(gym, 'PATCH', '/messaging', { quietStart: '00:00', quietEnd: '00:00', memberMessages: true, ...settings }));
  return gym;
}
const addPerson = async (gym: Actor, firstName: string, fields: object = {}): Promise<Json> => ok(call(gym, 'POST', '/people', { firstName, lastName: 'Lee', ...fields }));
const list = async (who: Actor, query = ''): Promise<Json[]> => ok(call(who, 'GET', `/conversations?${query}`));
const read = async (who: Actor, id: string): Promise<Json> => ok(call(who, 'GET', `/conversations/${id}`));
const withPerson = async (who: Actor, personId: string): Promise<Json> => read(who, (await ok(call(who, 'PUT', `/people/${personId}/conversation`))).id);
const bodies = (c: Json) => c.thread.items.map((i: Json) => i.body);
const way = (c: Json, channel: string) => c.channels.find((w: Json) => w.channel === channel);
const reply = (who: Actor, c: Json, fields: object = {}) => call(who, 'POST', `/conversations/${c.id}/replies`, { requestId: randomUUID(), channel: 'sms', body: 'Yes', seen: c.latestId, ...fields });
const write = (who: Actor, body: string, about?: string) => my(who, 'POST', '/messages', { requestId: randomUUID(), body }, about);

async function familyOf(gym: Actor, guardian: Member, childName: string): Promise<{ id: string; child: string }> {
  const made = await ok(call(gym, 'POST', '/families', { personId: guardian.personId, role: 'guardian', with: { newPerson: { firstName: childName, lastName: 'Lee' }, role: 'child' } }));
  return { id: made.id, child: made.people.find((p: Json) => p.role === 'child').personId };
}

describe('texts', () => {
  it('go into the conversation with the person whose number it is, which opens and is unread until staff see it', async () => {
    const gym = await gymWith();
    const phone = number();
    // Written the way people do.
    const ann = await addPerson(gym, 'Ann', { phone: `(${phone.slice(2, 5)}) ${phone.slice(5, 8)}-${phone.slice(8)}` });
    await text(gym, phone, 'Is the 6 pm class on?\u0000\u202e', { attachments: 2 });
    const [found] = await list(gym);
    expect(found).toMatchObject({ person: { id: ann.id, name: 'Ann Lee' }, phone: null, status: 'open', unread: true, assignedTo: null, last: { fromGym: false, channel: 'sms', excerpt: 'Is the 6 pm class on?' } });
    const c = await read(gym, found!.id);
    expect(c.thread.items).toMatchObject([{ kind: 'message', fromGym: false, body: 'Is the 6 pm class on?', address: phone, attachments: 2, delivery: null }]);
    expect(way(c, 'sms')).toEqual({ channel: 'sms', to: 'Ann Lee', address: phone, reason: null });
    expect(c.sharedNumbers).toEqual([]);

    await text(gym, phone, 'Hello?');
    await ok(call(gym, 'POST', `/conversations/${c.id}/read`, { upTo: c.latestId }));
    // The second came in after what was on the screen.
    expect((await ok(call(gym, 'GET', '/inbox'))).unread).toBe(1);
    await ok(call(gym, 'POST', `/conversations/${c.id}/read`, { upTo: (await read(gym, c.id)).latestId }));
    expect((await ok(call(gym, 'GET', '/inbox'))).unread).toBe(0);

    await ok(call(gym, 'PATCH', `/conversations/${c.id}`, { status: 'done' }));
    expect(await list(gym)).toEqual([]);
    await text(gym, phone, 'Thanks');
    expect(await list(gym, 'status=open&unread=true')).toMatchObject([{ id: c.id, status: 'open' }]);
  });

  it('count once when they are reported twice, at the same time too', async () => {
    const gym = await gymWith();
    const report = sms(number(), 'Once');
    const at = `sms/fake-sms/${gym.orgId}`;
    expect(await Promise.all([webhook(at, report), webhook(at, report), webhook(at, report)])).toEqual([204, 204, 204]);
    const [c] = await list(gym);
    expect(bodies(await read(gym, c!.id))).toEqual(['Once']);
  });

  it('from an unknown number begin one conversation, also when several arrive at once', async () => {
    const gym = await gymWith();
    const phone = number();
    await Promise.all(['a', 'b', 'c'].map((body) => text(gym, phone, body)));
    const found = await list(gym);
    expect(found).toMatchObject([{ person: null, phone }]);
    const c = await read(gym, found[0]!.id);
    expect(bodies(c).toSorted()).toEqual(['a', 'b', 'c']);
    expect(c.channels).toEqual([
      { channel: 'app', to: null, address: null, reason: 'Nobody at the gym is known by this number yet' },
      { channel: 'sms', to: null, address: phone, reason: null },
      { channel: 'email', to: null, address: null, reason: 'No email address on file' },
    ]);
    await ok(reply(gym, c, { body: 'Who is this?' }));
    await h.deliverMessages(gym.orgId);
    expect(h.sms.sent.filter((s) => s.input.to === phone).map((s) => s.input.body)).toEqual(['Who is this?']);
  });

  it('from a number several people share are nobody’s until staff wrote to one of them, and say so', async () => {
    const gym = await gymWith();
    const phone = number();
    const [ann, ben] = [await addPerson(gym, 'Ann', { phone }), await addPerson(gym, 'Ben', { phone })];
    await text(gym, phone, 'Can I freeze my plan?');
    const unknown = await read(gym, (await list(gym))[0]!.id);
    expect(unknown).toMatchObject({ person: null, phone, sharedNumbers: [{ phone, people: [{ id: ann.id, name: 'Ann Lee' }, { id: ben.id, name: 'Ben Lee' }] }] });

    await ok(call(gym, 'POST', `/people/${ben.id}/messages`, { requestId: randomUUID(), message: { channel: 'sms', body: 'Coming today?' } }));
    await h.deliverMessages(gym.orgId);
    await text(gym, phone, 'On my way');
    const withBen = await withPerson(gym, ben.id);
    expect(bodies(withBen)).toEqual(['Coming today?', 'On my way']);
    expect(withBen.sharedNumbers).toEqual([{ phone, people: [{ id: ann.id, name: 'Ann Lee' }] }]);
  });

  it('answer a question about a child in the child’s conversation, though they come from the guardian', async () => {
    const gym = await gymWith();
    const phone = number();
    const pat = await addMemberWithAccount(h, gym.orgId);
    await ok(call(gym, 'PATCH', `/people/${pat.personId}`, { phone }));
    const { child } = await familyOf(gym, pat, 'Kim');
    await text(gym, phone, 'About me');
    expect(bodies(await withPerson(gym, pat.personId))).toEqual(['About me']);
    const c = await withPerson(gym, child);
    expect(way(c, 'sms')).toMatchObject({ to: 'Mia Member', address: phone, reason: null });
    await ok(reply(gym, c, { body: 'Is Kim better?' }));
    await h.deliverMessages(gym.orgId);
    expect(h.sms.sent.at(-1)!.input.body).toBe('About Kim Lee: Is Kim better?');
    await text(gym, phone, 'Yes, much');
    expect(bodies(await withPerson(gym, child))).toEqual(['About Kim Lee: Is Kim better?', 'Yes, much']);
  });

  it('that say only STOP start no conversation, but show in one there is, and close the way back', async () => {
    const gym = await gymWith();
    const phone = number();
    await text(gym, phone, 'STOP', { keyword: 'stop' });
    expect(await list(gym, 'status=all')).toEqual([]);
    await text(gym, phone, 'START', { keyword: 'start' });
    // Also carrier words, but people mean something by them.
    await text(gym, phone, 'Yes', { keyword: 'start' });
    const [c] = await list(gym);
    expect(c).toMatchObject({ unread: true });
    await ok(call(gym, 'PATCH', `/conversations/${c!.id}`, { status: 'done' }));
    await ok(call(gym, 'POST', `/conversations/${c!.id}/read`, { upTo: (await read(gym, c!.id)).latestId }));
    await text(gym, phone, 'stop', { keyword: 'stop' });
    const after = await read(gym, c!.id);
    expect(after).toMatchObject({ status: 'done', unread: false });
    expect(after.thread.items.at(-1)).toMatchObject({ body: 'stop', note: expect.stringContaining('stops all texts') });
    expect(way(after, 'sms').reason).toBe('Replied STOP');
    expect(await refusal(reply(gym, after))).toEqual([409, 'This cannot be sent: Replied STOP']);
  });

  it('that say only STOP show with the person staff linked the number to, not where nothing has been said yet', async () => {
    const gym = await gymWith();
    const [linked, profile] = [number(), number()];
    const ann = await addPerson(gym, 'Ann', { phone: profile });
    await text(gym, linked, 'My other phone');
    await ok(call(gym, 'POST', `/conversations/${(await list(gym))[0]!.id}/link`, { personId: ann.id }));
    await text(gym, linked, 'STOP', { keyword: 'stop' });
    expect(bodies(await withPerson(gym, ann.id))).toEqual(['My other phone', 'STOP']);

    // Two share this one, and staff have only looked at the conversation with the first.
    const shared = number();
    const [ben, eve] = [await addPerson(gym, 'Ben', { phone: shared }), await addPerson(gym, 'Eve', { phone: shared })];
    await text(gym, shared, 'One of us');
    await withPerson(gym, ben.id);
    await text(gym, shared, 'STOP', { keyword: 'stop' });
    expect(bodies(await withPerson(gym, ben.id))).toEqual([]);
    expect(bodies(await withPerson(gym, eve.id))).toEqual([]);
    expect(bodies(await read(gym, (await list(gym)).find((c) => c.phone === shared)!.id))).toEqual(['One of us', 'STOP']);
  });

  it('to the server’s shared number go to the only gym that texted the person lately, and to nobody if there are two', async () => {
    const [one, two] = [await gymWith(), await gymWith()];
    const phone = number();
    const shared = async (body: string) => expect(await webhook('sms/fake-sms', sms(phone, body))).toBe(204);
    const all = async () => [(await list(one, 'status=all')).map((c) => c.last.excerpt), (await list(two, 'status=all')).map((c) => c.last.excerpt)];
    const tell = async (gym: Actor) => {
      const person = await addPerson(gym, 'Ann', { phone });
      await ok(call(gym, 'POST', `/people/${person.id}/messages`, { requestId: randomUUID(), message: { channel: 'sms', body: 'Hi' } }));
      await h.deliverMessages(gym.orgId);
    };
    await shared('Nobody texted me');
    expect(await all()).toEqual([[], []]);
    await tell(one);
    await shared('Hi one');
    expect(await all()).toEqual([['Hi one'], []]);
    await tell(two);
    await shared('Which gym?');
    expect(await all()).toEqual([['Hi one'], ['Hi']]);
    // Known to have stopped all the same.
    await webhook('sms/fake-sms', sms(phone, 'STOP', { keyword: 'stop' }));
    expect(way(await read(one, (await list(one))[0]!.id), 'sms').reason).toBe('Replied STOP');
  });

  it('are kept up to a limit per hour, from one number and from strangers together', async () => {
    const gym = await gymWith();
    const phone = number();
    for (let i = 0; i < 32; i += 1) await text(gym, phone, `${i}`);
    const c = await read(gym, (await list(gym))[0]!.id);
    expect(c.thread.items).toHaveLength(30);
    expect(c.dropped).toBe(2);

    await rows("insert into conversations (org_id, phone, last_message_at) select $1, '+1444' || (1000000 + n), now() from generate_series(1, 59) n", [gym.orgId]);
    await text(gym, number(), 'One too many');
    expect(await list(gym, 'q=too many&status=all')).toEqual([]);
    const ann = await addPerson(gym, 'Ann', { phone: number() });
    await text(gym, ann.phone, 'I am a member');
    expect(await list(gym, 'q=am a member')).toHaveLength(1);
  });
});

describe('a number nobody is known by', () => {
  it('is linked to a person, whose conversation takes everything over', async () => {
    const gym = await gymWith();
    const phone = number();
    const ann = await addPerson(gym, 'Ann', { phone: number() });
    await text(gym, ann.phone, 'First');
    await text(gym, phone, 'New number, Ann here');
    const [stranger] = await list(gym, 'q=new number');
    const linked = await ok(call(gym, 'POST', `/conversations/${stranger!.id}/link`, { personId: ann.id }));
    await text(gym, phone, 'Third');
    const c = await read(gym, linked.id);
    expect(bodies(c)).toEqual(['First', 'New number, Ann here', 'Third']);
    expect(c).toMatchObject({ person: { id: ann.id }, unread: true, linkedNumbers: [phone] });
    expect(way(c, 'sms').address).toBe(ann.phone);
    expect(await list(gym, 'status=all')).toHaveLength(1);
    expect((await call(gym, 'GET', `/conversations/${stranger!.id}`)).statusCode).toBe(404);
    expect(await refusal(call(gym, 'POST', `/conversations/${c.id}/link`, { personId: ann.id }))).toEqual([409, 'This conversation is already with a person']);

    // It was somebody else after all.
    const apart = await ok(call(gym, 'POST', `/conversations/${c.id}/unlink`, { phone }));
    expect(await read(gym, apart.id)).toMatchObject({ person: null, phone, status: 'open', unread: true });
    expect(bodies(await read(gym, apart.id))).toEqual(['New number, Ann here', 'Third']);
    expect(bodies(await read(gym, c.id))).toEqual(['First']);
    await text(gym, phone, 'Fourth');
    expect(bodies(await read(gym, apart.id))).toHaveLength(3);
    expect((await call(gym, 'POST', `/conversations/${c.id}/unlink`, { phone })).statusCode).toBe(404);
  });

  it('can be put on the profile, which then has to change before the link is undone', async () => {
    const gym = await gymWith();
    const phone = number();
    const ann = await addPerson(gym, 'Ann');
    await text(gym, phone, 'Hi');
    const { id } = await ok(call(gym, 'POST', `/conversations/${(await list(gym))[0]!.id}/link`, { personId: ann.id, savePhone: true }));
    expect(await ok(call(gym, 'GET', `/people/${ann.id}`))).toMatchObject({ phone });
    expect(await refusal(call(gym, 'POST', `/conversations/${id}/unlink`, { phone }))).toEqual([409, 'The number is on the profile of Ann Lee. Change it there first.']);
  });

  it.each(['link', 'lead'])('goes through (%s) while whoever has the conversation is taken off the staff', async (how) => {
    const gym = await gymWith();
    const sam = await addStaff(h, gym, 'Front desk');
    await text(gym, number(), 'Hello');
    const { id } = (await list(gym))[0]!;
    await ok(call(gym, 'PATCH', `/conversations/${id}`, { assignedTo: sam.userId }));
    const body = how === 'link' ? { personId: (await addPerson(gym, 'Ann')).id } : { firstName: 'Ann', lastName: 'Lee' };
    const into = await whileLocked(
      h,
      (c) => c.query('select 1 from org_members where org_id = $1 and user_id = $2 for update', [gym.orgId, sam.userId]),
      () => ok(call(gym, 'POST', `/conversations/${id}/${how}`, body)),
      (c) => c.query('delete from org_members where org_id = $1 and user_id = $2', [gym.orgId, sam.userId]),
    );
    expect(await read(gym, into.id)).toMatchObject({ assignedTo: null, person: { name: 'Ann Lee' } });
  });

  it('is not a child’s, whose messages go to a guardian', async () => {
    const gym = await gymWith();
    const { child } = await familyOf(gym, await addMemberWithAccount(h, gym.orgId), 'Kim');
    await text(gym, number(), 'Hi');
    expect(await refusal(call(gym, 'POST', `/conversations/${(await list(gym))[0]!.id}/link`, { personId: child }))).toEqual([409, 'Kim Lee is a child in a family. Choose the guardian whose number it is.']);
  });

  it('becomes a lead, with what they wrote on the timeline', async () => {
    const gym = await gymWith();
    const phone = number();
    await text(gym, phone, 'Do you have kids classes?');
    const [stranger] = await list(gym);
    const known = await addPerson(gym, 'Ann', { email: `ann-${unique()}@example.com` });
    const lead = (fields: object) => call(gym, 'POST', `/conversations/${stranger!.id}/lead`, { firstName: 'Lou', lastName: 'New', ...fields });
    expect((await refusal(lead({ email: known.email })))[0]).toBe(409);
    const c = await read(gym, (await ok(lead({}))).id);
    expect(c.person).toMatchObject({ name: 'Lou New', status: 'lead' });
    expect(await ok(call(gym, 'GET', `/people/${c.person.id}/lead`))).toMatchObject({ stage: 'new', source: 'Text message' });
    const timeline = () => ok(call(gym, 'GET', `/people/${c.person.id}/timeline`));
    expect(await timeline()).toMatchObject([{ kind: 'received', body: 'Do you have kids classes?', message: { channel: 'sms', status: 'received' } }]);
    await ok(reply(gym, c, { body: 'We do' }));
    expect(await ok(call(gym, 'GET', `/people/${c.person.id}/lead`))).toMatchObject({ stage: 'contacted' });
    expect((await timeline()).map((e: Json) => e.kind).toSorted()).toEqual(['message', 'received', 'stage']);
  });
});

describe('answers by staff', () => {
  it('go out once per request, and are in the thread with what became of them', async () => {
    const gym = await gymWith();
    const ann = await addPerson(gym, 'Ann', { phone: number() });
    await text(gym, ann.phone, 'Hello');
    const c = await withPerson(gym, ann.id);
    const requestId = randomUUID();
    const answers = await Promise.all([1, 2, 3].map(() => reply(gym, c, { requestId, body: 'Hi {{person.firstName}}' })));
    expect(new Set(answers.map((a) => a.json().id)).size).toBe(1);
    // The same id with other words is not an answer that went out.
    const changed = await reply(gym, c, { requestId, body: 'Hi again' });
    expect([changed.statusCode, changed.json().error.code]).toEqual([409, 'already_sent']);
    await h.deliverMessages(gym.orgId);
    const after = await read(gym, c.id);
    expect(after.thread.items.at(-1)).toMatchObject({ fromGym: true, by: 'Olive Owner', body: 'Hi Ann', delivery: { status: 'sent' } });
    expect(after.thread.items).toHaveLength(2);
    // Answering what is on the screen means having read it.
    expect(after.unread).toBe(false);
    expect((await refusal(reply(gym, after, { body: '{{person.shoeSize}}' })))[0]).toBe(400);
    expect((await refusal(reply(gym, after, { body: '\u0007 ' })))[0]).toBe(400);
    const events = await rows("select payload from outbox_events where org_id = $1 and type = 'conversation.answered'", [gym.orgId]);
    expect(events.map((e) => e.payload)).toEqual([{ conversationId: c.id, entryId: answers[0]!.json().id, personId: ann.id, channel: 'sms', byUserId: gym.userId }]);
  });

  it('do not cross: whoever has not seen a colleague’s answer is told first', async () => {
    const gym = await gymWith();
    const sam = await addStaff(h, gym, 'Front desk');
    const ann = await addPerson(gym, 'Ann', { phone: number() });
    await text(gym, ann.phone, 'Is there parking?');
    const c = await withPerson(gym, ann.id);
    const both = await Promise.all([reply(gym, c, { body: 'Yes' }), reply(sam, c, { body: 'No' })]);
    expect(both.map((r) => r.statusCode).toSorted()).toEqual([201, 409]);
    const refused = both[0]!.statusCode === 409 ? gym : sam;
    expect(both.find((r) => r.statusCode === 409)!.json().error.code).toBe('answered_meanwhile');
    // Another message from Ann in between is no reason to refuse.
    const seen = await read(refused, c.id);
    await text(gym, ann.phone, 'Thanks');
    await ok(reply(refused, seen, { body: 'Behind the building' }));
    expect(bodies(await read(gym, c.id))).toHaveLength(4);
    expect((await read(gym, c.id)).unread).toBe(true);
  });

  it('by text at night need a choice, and wait or go out as chosen', async () => {
    const gym = await gymWith({ quietStart: '00:00', quietEnd: '23:59' });
    const ann = await addPerson(gym, 'Ann', { phone: number(), email: `ann-${unique()}@example.com` });
    const at = (await rows("select extract(hour from now() at time zone 'UTC') * 60 + extract(minute from now() at time zone 'UTC') as m"))[0]!.m;
    if (Number(at) === 1439) return;
    const c = await withPerson(gym, ann.id);
    expect(new Date(c.quietUntil).getTime()).toBeGreaterThan(Date.now());
    const [status, words] = await refusal(reply(gym, c));
    expect([status, words]).toEqual([409, expect.stringContaining('quiet hours')]);
    await ok(reply(gym, c, { body: 'Tomorrow', quietHours: 'wait' }));
    await ok(reply(gym, c, { body: 'Now', quietHours: 'send' }));
    await ok(reply(gym, c, { body: 'By email', channel: 'email' }));
    await h.deliverMessages(gym.orgId);
    const { items } = (await read(gym, c.id)).thread;
    expect(items.map((i: Json) => [i.body, i.delivery.status])).toEqual([['Tomorrow', 'queued'], ['Now', 'sent'], ['By email', 'sent']]);
    expect(items[0].delivery.sendAfter).toBe(c.quietUntil);
  });

  it('use only a channel that reaches the person, and say why another does not', async () => {
    const gym = await gymWith();
    const ann = await addPerson(gym, 'Ann', { phone: number(), email: `ann-${unique()}@example.com` });
    await ok(call(gym, 'PATCH', `/people/${ann.id}/messaging`, { serviceSms: false }));
    await rows("insert into message_suppressions (org_id, channel, address, reason) values ($1, 'email', $2, 'bounce')", [gym.orgId, ann.email]);
    const c = await withPerson(gym, ann.id);
    expect(c.channels.map((w: Json) => w.reason)).toEqual(['Ann Lee has no account for the app', 'Has turned off text messages', 'An earlier message to this address bounced']);
    for (const channel of ['app', 'sms', 'email']) expect((await refusal(reply(gym, c, { channel })))[0]).toBe(409);
    expect(await list(gym, 'status=all')).toEqual([]);
  });
});

describe('the inbox', () => {
  it('is filtered, searched and shared out', async () => {
    const gym = await gymWith();
    const sam = await addStaff(h, gym, 'Front desk');
    const coach = await addStaff(h, gym, 'Coach');
    const people = [await addPerson(gym, 'Ann', { phone: number(), email: `needle-${unique()}@example.com` }), await addPerson(gym, 'Ben', { phone: number() }), await addPerson(gym, 'Cy', { phone: number() })];
    for (const p of people) await text(gym, p.phone, `I am ${p.firstName}, 100% sure`);
    const names = async (query: string, who: Actor = gym) => (await list(who, query)).map((c) => c.person.name.split(' ')[0]);
    expect(await names('')).toEqual(['Cy', 'Ben', 'Ann']);
    expect(await names('limit=1&offset=1')).toEqual(['Ben']);
    const [cy, ben] = await list(gym);
    await ok(call(gym, 'PATCH', `/conversations/${ben!.id}`, { assignedTo: sam.userId }));
    expect(await names('assigned=me', sam)).toEqual(['Ben']);
    expect(await names(`assigned=${sam.userId}`)).toEqual(['Ben']);
    expect(await names('assigned=none')).toEqual(['Cy', 'Ann']);
    expect(await refusal(call(gym, 'PATCH', `/conversations/${ben!.id}`, { assignedTo: coach.userId }))).toEqual([400, 'Choose someone on the staff whose role lets them answer']);

    await ok(call(gym, 'POST', `/conversations/${cy!.id}/read`, { upTo: (await read(gym, cy!.id)).latestId }));
    expect(await names('unread=true')).toEqual(['Ben', 'Ann']);
    await ok(call(gym, 'PATCH', `/conversations/${cy!.id}`, { unread: true }));
    expect(await names('unread=true')).toEqual(['Cy', 'Ben', 'Ann']);
    await ok(call(gym, 'PATCH', `/conversations/${cy!.id}`, { status: 'done' }));
    expect(await names('status=done')).toEqual(['Cy']);

    const find = (q: string) => names(`status=all&q=${encodeURIComponent(q)}`);
    expect(await find('ben lee')).toEqual(['Ben']);
    expect(await find('needle')).toEqual(['Ann']);
    expect(await find('i am cy')).toEqual(['Cy']);
    expect(await find('100%')).toEqual(['Cy', 'Ben', 'Ann']);
    expect(await find('10_%')).toEqual([]);
    const p = people[1]!.phone;
    expect(await find(`(${p.slice(2, 5)}) ${p.slice(5, 8)}-${p.slice(8)}`)).toEqual(['Ben']);

    // Whoever leaves the staff leaves their conversations to the others.
    await rows('delete from org_members where org_id = $1 and user_id = $2', [gym.orgId, sam.userId]);
    expect(await names('assigned=none')).toEqual(['Ben', 'Ann']);
  });

  it('opens to those whose role says so, reading and answering apart, and to nobody at another gym', async () => {
    const gym = await gymWith();
    const other = await registerOwner(h);
    const ann = await addPerson(gym, 'Ann', { phone: number() });
    await text(gym, ann.phone, 'Secret');
    const c = await withPerson(gym, ann.id);
    const make = async (name: string, permissions: string[]) => {
      await ok(call(gym, 'POST', '/roles', { name, permissions }));
      return addStaff(h, gym, name);
    };
    const reader = await make('Reader', ['inbox.read']);
    const log = await make('Log', ['message.read', 'message.send', 'people.read']);
    const coach = await addStaff(h, gym, 'Coach');
    expect(bodies(await read(reader, c.id))).toEqual(['Secret']);
    for (const [method, path, body] of [
      ['POST', '/replies', { requestId: randomUUID(), channel: 'sms', body: 'x', seen: null }],
      ['POST', '/read', { upTo: c.latestId }],
      ['PATCH', '', { status: 'done' }],
      ['POST', '/link', { personId: ann.id }],
    ] as const) {
      expect((await call(reader, method, `/conversations/${c.id}${path}`, body)).statusCode, path).toBe(403);
      expect((await call({ ...other, orgId: other.orgId }, method, `/conversations/${c.id}${path}`, body)).statusCode, path).toBe(404);
    }
    for (const who of [log, coach]) for (const path of ['/inbox', '/conversations', `/conversations/${c.id}`]) expect((await call(who, 'GET', path)).statusCode).toBe(403);
    // Their timeline of a person leaves out what the person wrote.
    expect(await ok(call(coach, 'GET', `/people/${ann.id}/timeline`))).toEqual([]);
    expect((await call(other, 'GET', `/conversations/${c.id}`)).statusCode).toBe(404);
    expect((await call(other, 'PUT', `/people/${ann.id}/conversation`)).statusCode).toBe(404);
    // Changing profiles is a permission of its own.
    await text(gym, number(), 'Hi');
    const clerk = await make('Clerk', ['inbox.read', 'inbox.reply']);
    const [stranger] = await list(clerk, 'q=hi');
    expect((await call(clerk, 'POST', `/conversations/${stranger!.id}/lead`, { firstName: 'A', lastName: 'B' })).statusCode).toBe(403);
    expect((await call(clerk, 'POST', `/conversations/${stranger!.id}/link`, { personId: ann.id, savePhone: true })).statusCode).toBe(403);
  });

  it('shows what OpenJim sent by title only, in its place, to those who may see the log', async () => {
    const gym = await gymWith();
    const ann = await addPerson(gym, 'Ann', { phone: number(), email: `ann-${unique()}@example.com` });
    await text(gym, ann.phone, 'One');
    await h.db.withOrg(gym.orgId, (tx) => h.messenger.enqueue(tx, gym.orgId, { template: { channel: 'email', category: 'transactional', subject: 'Receipt', body: 'Paid' }, personId: ann.id, key: 'k' }));
    await text(gym, ann.phone, 'Two');
    const c = await withPerson(gym, ann.id);
    expect(c.thread.items).toMatchObject([{ body: 'One' }, { kind: 'automatic', subject: 'Receipt', body: null, delivery: { status: 'queued' } }, { body: 'Two' }]);
    await ok(call(gym, 'POST', '/roles', { name: 'Clerk', permissions: ['inbox.read'] }));
    expect(bodies(await read(await addStaff(h, gym, 'Clerk'), c.id))).toEqual(['One', 'Two']);
    expect(await list(gym)).toMatchObject([{ last: { excerpt: 'Two' } }]);
  });

  it('gives a long conversation page by page', async () => {
    const gym = await gymWith();
    const ann = await addPerson(gym, 'Ann');
    const { id } = await withPerson(gym, ann.id);
    await rows("insert into conversation_messages (org_id, conversation_id, from_gym, channel, body, created_at) select $1, $2, false, 'app', n::text, now() + n * interval '1 microsecond' from generate_series(1, 120) n", [gym.orgId, id]);
    let page = (await read(gym, id)).thread;
    let all = page.items;
    while (page.more) {
      page = await ok(call(gym, 'GET', `/conversations/${id}/messages?before=${all[0].id}`));
      all = [...page.items, ...all];
    }
    expect(all.map((i: Json) => Number(i.body))).toEqual(Array.from({ length: 120 }, (_, i) => i + 1));
  });
});

describe('members', () => {
  it('write in the app once their gym takes messages there, and read the answers', async () => {
    const gym = await gymWith({ memberMessages: false });
    const mia = await addMemberWithAccount(h, gym.orgId);
    expect(await ok(my(mia, 'GET', '/state'))).toEqual({ open: false, unread: false, started: false });
    expect(await refusal(write(mia, 'Hello'))).toEqual([409, 'This gym does not take messages here. Call or email them instead.']);
    expect(way(await withPerson(gym, mia.personId), 'app').reason).toBe('Messages in the app are switched off in the settings');
    await ok(call(gym, 'PATCH', '/messaging', { memberMessages: true }));

    const requestId = randomUUID();
    const twice = await Promise.all([1, 2].map(() => my(mia, 'POST', '/messages', { requestId, body: '  <b>Hello</b> ' })));
    expect(twice.map((r) => r.statusCode)).toEqual([201, 201]);
    const changed = await my(mia, 'POST', '/messages', { requestId, body: 'Something else' });
    expect([changed.statusCode, changed.json().error.code]).toEqual([409, 'already_sent']);
    const c = await withPerson(gym, mia.personId);
    expect(c.thread.items).toMatchObject([{ channel: 'app', by: 'Mia Member', body: '<b>Hello</b>', read: null }]);
    await ok(reply(gym, c, { channel: 'app', body: 'Hi {{person.firstName}}' }));
    expect(await ok(my(mia, 'GET', '/state'))).toEqual({ open: true, unread: true, started: true });
    const mine = await ok(my(mia, 'GET'));
    expect(mine).toMatchObject({ open: true, unread: true, more: false, messages: [{ fromGym: false, by: null, body: '<b>Hello</b>' }, { fromGym: true, by: null, body: 'Hi Mia' }] });
    expect((await read(gym, c.id)).thread.items.at(-1)).toMatchObject({ read: false });
    await ok(my(mia, 'POST', '/read', { upTo: mine.messages[1].id }));
    expect((await read(gym, c.id)).thread.items.at(-1)).toMatchObject({ read: true });

    // Texts stay out: the number may be somebody else's too.
    await ok(call(gym, 'PATCH', `/people/${mia.personId}`, { phone: number() }));
    await ok(reply(gym, await read(gym, c.id), { body: 'By text' }));
    expect((await ok(my(mia, 'GET'))).messages).toHaveLength(2);
    // Switched off again, what was written can still be read.
    await ok(call(gym, 'PATCH', '/messaging', { memberMessages: false }));
    expect(await ok(my(mia, 'GET'))).toMatchObject({ open: false, messages: [{}, {}] });
  });

  it('write for a child as its guardian, which the child does not find in an account of its own', async () => {
    const gym = await gymWith();
    const pat = await addMemberWithAccount(h, gym.orgId);
    const second = await addMemberWithAccount(h, gym.orgId);
    const { id, child } = await familyOf(gym, pat, 'Kim');
    await ok(call(gym, 'POST', `/families/${id}/members`, { personId: second.personId, role: 'guardian' }));
    await ok(write(pat, 'Kim is shy', child));
    const c = await withPerson(gym, child);
    expect(way(c, 'app')).toEqual({ channel: 'app', to: 'Mia Member', address: null, reason: null });
    await ok(reply(gym, c, { channel: 'app', body: 'We will take care' }));
    expect((await ok(my(second, 'GET', '', undefined, child))).messages).toMatchObject([{ by: 'Mia Member', body: 'Kim is shy' }, { fromGym: true }]);
    expect((await ok(my(pat, 'GET'))).messages).toEqual([]);

    await ok(call(gym, 'PATCH', `/families/${id}/members/${child}`, { role: 'adult' }));
    const kim = await addMemberWithAccount(h, gym.orgId);
    await rows('update people set user_id = null, email = null where id = $1', [kim.personId]);
    await rows('update people set user_id = $1 where id = $2', [kim.userId, child]);
    expect(await ok(my(kim, 'GET'))).toMatchObject({ unread: false, messages: [] });
    expect(await ok(my(kim, 'GET', '/state'))).toMatchObject({ started: false, unread: false });
    expect((await my(pat, 'GET', '', undefined, child)).statusCode).toBe(404);
    await ok(write(kim, 'It is me now'));
    expect((await ok(my(kim, 'GET'))).messages).toHaveLength(1);
  });

  it('cannot flood the gym, or write what is too long or nothing', async () => {
    const gym = await gymWith();
    const mia = await addMemberWithAccount(h, gym.orgId);
    for (const body of ['', ' \u0000 ', 'x'.repeat(2001)]) expect((await write(mia, body)).statusCode).toBe(400);
    await ok(write(mia, 'First'));
    const { id } = await withPerson(gym, mia.personId);
    await rows("insert into conversation_messages (org_id, conversation_id, from_gym, channel, body) select $1, $2, false, 'app', n::text from generate_series(1, 29) n", [gym.orgId, id]);
    expect(await refusal(write(mia, 'More'))).toEqual([429, expect.stringContaining('last hour')]);
  });
});

describe('email', () => {
  const email = (to: string, content: { text: string | null; problem?: string; automatic?: boolean }, more: Partial<FakeReceivedEmail> = {}): FakeReceivedEmail =>
    ({ type: 'inbound', providerMessageId: randomUUID(), from: 'ann@example.com', to: [to], subject: 'Re: Hello', attachments: 0, content: { automatic: false, ...content }, ...more });
  const replyTo = (address: string) => h.email.sent.findLast((s) => s.input.to.address === address)!.input.replyTo!;

  async function written(settings?: object) {
    const gym = await gymWith(settings);
    const ann = await addPerson(gym, 'Ann', { email: `ann-${unique()}@example.com` });
    const c = await withPerson(gym, ann.id);
    await ok(reply(gym, c, { channel: 'email', subject: 'Your plan', body: 'Shall we call you?' }));
    await h.deliverMessages(gym.orgId);
    return { gym, ann, id: c.id as string, address: replyTo(ann.email) };
  }

  it('from staff carries an address that leads back to the conversation; other email does not', async () => {
    const { gym, ann, id, address } = await written({ replyTo: 'desk@gym.example' });
    expect(address).toMatch(/^reply\+[0-9a-f]{32}@replies\.localhost\.test$/);
    await h.db.withOrg(gym.orgId, (tx) => h.messenger.enqueue(tx, gym.orgId, { template: { key: 'inbox.answer' }, personId: ann.id, data: { link: { url: 'https://x.example' } }, key: 'k' }));
    await h.deliverMessages(gym.orgId);
    expect(replyTo(ann.email)).toBe('desk@gym.example');

    const text = 'Yes <img src=x onerror=alert(1)>\n\nOn Tuesday Iron Works\nwrote:\n> Shall we call you?\n> ';
    const report = h.email.signWebhook([email(address.toUpperCase().replace('REPLY', 'reply').toLowerCase(), { text }, { from: ann.email, attachments: 1 })]);
    await Promise.all([webhook('email/fake-email', report), webhook('email/fake-email', report)]);
    const c = await read(gym, id);
    expect(c).toMatchObject({ unread: true, status: 'open', emailSubject: 'Re: Hello', last: { excerpt: 'Yes <img src=x onerror=alert(1)>' } });
    expect(c.thread.items.filter((i: Json) => !i.fromGym)).toMatchObject([{ channel: 'email', body: 'Yes <img src=x onerror=alert(1)>', subject: 'Re: Hello', attachments: 1, otherAddress: false }]);
    await webhook('email/fake-email', h.email.signWebhook([email(address, { text: 'Me too' }, { from: 'stranger@example.com' })]));
    expect((await read(gym, id)).thread.items.at(-1)).toMatchObject({ address: 'stranger@example.com', otherAddress: true });
  });

  it('keeps its subject however often it goes back and forth about a child', async () => {
    const gym = await gymWith();
    const mia = await addMemberWithAccount(h, gym.orgId);
    const { child } = await familyOf(gym, mia, 'Kim');
    await ok(reply(gym, await withPerson(gym, child), { channel: 'email', subject: 'Shoes', body: 'Which size?' }));
    for (let i = 0; i < 2; i++) {
      await h.deliverMessages(gym.orgId);
      const { subject } = h.email.sent.findLast((s) => s.input.to.address === mia.email)!.input;
      expect(subject).toBe(i ? 'Kim: Re: Shoes' : 'Kim: Shoes');
      await webhook('email/fake-email', h.email.signWebhook([email(replyTo(mia.email), { text: '36' }, { from: mia.email, subject: `RE: ${subject}` })]));
      const c = await withPerson(gym, child);
      expect(c.emailSubject).toBe('Re: Shoes');
      await ok(reply(gym, c, { channel: 'email', body: 'Thanks' }));
    }
  });

  it('that a program wrote does not reopen anything, and one that cannot be read says why', async () => {
    const { gym, id, address } = await written();
    await webhook('email/fake-email', h.email.signWebhook([email(address, { text: 'I am away', automatic: true })]));
    expect(await read(gym, id)).toMatchObject({ unread: false, status: 'done' });
    await webhook('email/fake-email', h.email.signWebhook([email(address, { text: null, problem: 'The key may not read' })]));
    const c = await read(gym, id);
    expect(c.unread).toBe(true);
    expect(c.thread.items.slice(1)).toMatchObject([{ note: 'Sent automatically by their email program.' }, { body: '', note: 'The key may not read' }]);
  });

  it('to an address nobody was given goes nowhere, and a gym’s own account reaches only its own conversations', async () => {
    const { gym, id, address } = await written();
    const [, other] = [gym, await gymWith({ emailFrom: 'desk@other.example', emailReplyDomain: 'Replies.Other.Example' })];
    await ok(call(other, 'PUT', '/messaging/providers/email', { provider: 'own-email', credentials: { apiKey: 'good' } }));
    expect(await ok(call(other, 'GET', '/messaging'))).toMatchObject({ emailRepliesToInbox: true, emailReplyDomain: 'replies.other.example' });
    const before = (await read(gym, id)).thread.items.length;
    for (const to of [replyAddress('0'.repeat(32), 'replies.localhost.test'), 'desk@replies.localhost.test']) {
      expect(await webhook('email/fake-email', h.email.signWebhook([email(to, { text: 'x' })]))).toBe(204);
    }
    expect(await webhook(`email/own-email/${other.orgId}`, own.signWebhook([email(address, { text: 'x' })], other.orgId))).toBe(204);
    expect((await read(gym, id)).thread.items).toHaveLength(before);

    const bob = await addPerson(other, 'Bob', { email: `bob-${unique()}@example.com` });
    await ok(reply(other, await withPerson(other, bob.id), { channel: 'email' }));
    await h.deliverMessages(other.orgId);
    const theirs = own.sent.at(-1)!.input;
    expect(theirs).toMatchObject({ subject: 'A message from Iron Works', replyTo: expect.stringMatching(/@replies\.other\.example$/) });
    await webhook(`email/own-email/${other.orgId}`, own.signWebhook([email(theirs.replyTo!, { text: 'Hi' })], other.orgId));
    expect(bodies(await withPerson(other, bob.id))).toEqual(['Yes', 'Hi']);
    // Without a domain of its own, replies go where they always went.
    await ok(call(other, 'PATCH', '/messaging', { emailReplyDomain: null, replyTo: 'desk@other.example' }));
    await ok(reply(other, await withPerson(other, bob.id), { channel: 'email' }));
    await h.deliverMessages(other.orgId);
    expect(own.sent.at(-1)!.input.replyTo).toBe('desk@other.example');
  });

  it('leaves out what it answers, unless they wrote between the lines', () => {
    expect(withoutQuote('Fine.\n\nAm Mo. schrieb Iron:\n> Hi\n\n> there\n')).toBe('Fine.');
    expect(withoutQuote('> Monday?\nYes\n> Tuesday?\nNo')).toBe('> Monday?\nYes\n> Tuesday?\nNo');
    expect(withoutQuote('> Monday?\nYes\n> bye')).toBe('> Monday?\nYes\n> bye');
    expect(withoutQuote('Ok\n-----Original Message-----\nFrom: x')).toBe('Ok');
    expect(withoutQuote('> only a quote')).toBe('> only a quote');
    expect(withoutQuote('Bring:\n- shoes')).toBe('Bring:\n- shoes');
  });
});

describe('email about new messages', () => {
  const notices = async (gym: Actor, key: string) =>
    (await rows('select m.recipient, m.subject, m.body_text from messages m where org_id = $1 and template_key = $2 order by created_at, recipient', [gym.orgId, key])) as Array<{ recipient: string; subject: string; body_text: string }>;
  const staffEmail = async (who: Actor) => (await rows('select email from users where id = $1', [who.userId]))[0]!.email as string;

  it('goes to staff who want it, once until the conversation is read, and to whom it is assigned alone', async () => {
    const gym = await gymWith();
    const [sam, kim] = [await addStaff(h, gym, 'Front desk'), await addStaff(h, gym, 'Front desk')];
    const ann = await addPerson(gym, 'Ann', { phone: number() });
    const told = async () => {
      await h.processEvents(gym.orgId);
      return (await notices(gym, 'inbox.staff_notice')).map((n) => n.recipient);
    };
    await text(gym, ann.phone, 'Nobody asked for email');
    expect(await told()).toEqual([]);
    for (const who of [gym, sam]) expect(await ok(call(who, 'PUT', '/inbox/notices', { emailMe: true }))).toEqual({ emailMe: true });
    expect((await ok(call(kim, 'GET', '/inbox'))).emailMe).toBe(false);
    await text(gym, ann.phone, 'My secret');
    await text(gym, ann.phone, 'Another');
    const both = [gym.email, await staffEmail(sam)].toSorted();
    expect((await told()).toSorted()).toEqual(both);
    const [notice] = await notices(gym, 'inbox.staff_notice');
    expect(notice).toMatchObject({ subject: 'New message from Ann Lee', body_text: expect.stringContaining('by text') });
    expect(notice!.body_text).not.toContain('secret');

    const c = await withPerson(gym, ann.id);
    await ok(call(gym, 'POST', `/conversations/${c.id}/read`, { upTo: c.latestId }));
    await ok(call(gym, 'PATCH', `/conversations/${c.id}`, { assignedTo: sam.userId }));
    await text(gym, ann.phone, 'For Sam');
    expect(await told()).toHaveLength(3);
    expect((await told()).filter((r) => r === both.find((b) => b !== gym.email))).toHaveLength(2);

    // Read before the worker got to it.
    await text(gym, number(), 'Quick');
    const [quick] = await list(gym, 'q=quick');
    await ok(call(gym, 'POST', `/conversations/${quick!.id}/read`, { upTo: (await read(gym, quick!.id)).latestId }));
    expect(await told()).toHaveLength(3);
    // A role that lost the inbox, and somebody who changed their mind.
    await rows("update roles set permissions = array_remove(permissions, 'inbox.read') where org_id = $1", [gym.orgId]);
    await ok(call(gym, 'PUT', '/inbox/notices', { emailMe: false }));
    await text(gym, number(), 'Late');
    expect(await told()).toHaveLength(3);
  });

  it('goes to a member the gym answered in the app, once until they have read it', async () => {
    const gym = await gymWith();
    const mia = await addMemberWithAccount(h, gym.orgId);
    await ok(write(mia, 'Hi'));
    const answer = async (body: string) => {
      await ok(reply(gym, await withPerson(gym, mia.personId), { channel: 'app', body }));
      await h.processEvents(gym.orgId);
      return (await notices(gym, 'inbox.answer')).length;
    };
    expect([await answer('One'), await answer('Two')]).toEqual([1, 1]);
    expect((await notices(gym, 'inbox.answer'))[0]).toMatchObject({ recipient: mia.email, subject: 'Iron Works has answered you' });
    await ok(my(mia, 'POST', '/read', { upTo: (await ok(my(mia, 'GET'))).messages.at(-1).id }));
    expect(await answer('Three')).toBe(2);
  });

  it('about a child goes to every guardian who can read it, and to none without an account', async () => {
    const gym = await gymWith();
    const [mia, pat] = [await addMemberWithAccount(h, gym.orgId), await addMemberWithAccount(h, gym.orgId)];
    const first = await addPerson(gym, 'Ann', { email: `ann-${unique()}@example.com` });
    const made = await ok(call(gym, 'POST', '/families', { personId: first.id, role: 'guardian', with: { newPerson: { firstName: 'Kim', lastName: 'Lee' }, role: 'child' } }));
    for (const { personId } of [mia, pat]) await ok(call(gym, 'POST', `/families/${made.id}/members`, { personId, role: 'guardian' }));
    const child = made.people.find((p: Json) => p.role === 'child').personId;
    for (const who of [mia, pat]) await h.app.inject({ method: 'PUT', url: '/v1/me/device', headers: who.headers, payload: { service: 'fake-push', token: `FakePush[phone-${unique()}]`, platform: 'ios' } });
    await ok(write(pat, 'Is Kim fine?', child));
    for (const body of ['Yes', 'Very']) await ok(reply(gym, await withPerson(gym, child), { channel: 'app', body }));
    await h.processEvents(gym.orgId);
    const sent = await rows("select channel, person_id, about_person_id, body_text, push_link from messages where org_id = $1 and template_key like 'inbox.answer%'", [gym.orgId]);
    expect(sent.map((m) => [m.channel, m.person_id]).toSorted()).toEqual(['email', 'push'].flatMap((channel) => [mia, pat].map((m) => [channel, m.personId])).toSorted());
    for (const m of sent) {
      expect(m.about_person_id).toBe(child);
      if (m.channel === 'email') expect(m.body_text).toContain('/member/messages');
      else expect(m.push_link).toMatchObject({ person: child });
    }
  });
});

describe('notifications about new messages', () => {
  const pushes = async (gym: Actor) =>
    (await rows("select user_id, subject, body_text, push_kind, push_link, status from messages where org_id = $1 and channel = 'push' order by created_at, user_id", [gym.orgId])) as Json[];
  const phone = async (who: Pick<Actor, 'headers'>) =>
    expect((await h.app.inject({ method: 'PUT', url: '/v1/me/device', headers: who.headers, payload: { service: 'fake-push', token: `FakePush[phone-${unique()}]`, platform: 'ios' } })).statusCode).toBe(200);
  const told = async (gym: Actor) => {
    await h.processEvents(gym.orgId);
    return (await pushes(gym)).map((p) => p.user_id);
  };

  it('go to the phones of staff who may answer, once until it is read, and say neither who wrote nor what', async () => {
    const gym = await gymWith();
    const [sam, kim, coach] = [await addStaff(h, gym, 'Front desk'), await addStaff(h, gym, 'Front desk'), await addStaff(h, gym, 'Coach')];
    for (const who of [sam, kim, coach]) await phone(who);
    const ann = await addPerson(gym, 'Ann', { phone: number() });
    await text(gym, ann.phone, 'My secret');
    await text(gym, ann.phone, 'Another');
    expect((await told(gym)).toSorted()).toEqual([sam.userId, kim.userId].toSorted());
    const c = await withPerson(gym, ann.id);
    const [first] = await pushes(gym);
    expect(first).toMatchObject({ push_kind: 'inbox', push_link: { as: 'staff', to: 'conversation', id: c.id, org: gym.orgId } });
    expect(first!.subject + first!.body_text).not.toMatch(/secret|Ann/);
    // The thread lists messages with the person, not what staff got.
    expect((await read(gym, c.id)).thread.items).toHaveLength(2);

    const next = async (body: string) => {
      await ok(call(gym, 'POST', `/conversations/${c.id}/read`, { upTo: (await read(gym, c.id)).latestId }));
      const before = (await told(gym)).length;
      await text(gym, ann.phone, body);
      return (await told(gym)).slice(before);
    };
    await ok(call(gym, 'PATCH', `/conversations/${c.id}`, { assignedTo: sam.userId }));
    expect(await next('For Sam')).toEqual([sam.userId]);
    // Someone it is assigned to who hears nothing must not keep it from the others.
    await ok(call(sam, 'PATCH', '/push-preferences', { inbox: false }));
    await next('Sam is off');
    expect((await pushes(gym)).slice(-2).map((p) => [p.user_id, p.status]).toSorted()).toEqual([[kim.userId, 'queued'], [sam.userId, 'skipped']].toSorted());
  });

  it('do not go out once it has been read, also when they waited for the morning', async () => {
    const gym = await gymWith();
    const mia = await addMemberWithAccount(h, gym.orgId);
    for (const who of [gym, mia]) await phone(who);
    const statuses = async () => {
      await h.deliverMessages(gym.orgId);
      return (await rows("select push_kind, status, detail from messages where org_id = $1 and channel = 'push' order by created_at", [gym.orgId])).map((m) => [m.push_kind, m.status, m.detail]);
    };
    const nothing = 'Nothing was left to read there';
    const readByGym = async (c: Json) => ok(call(gym, 'POST', `/conversations/${c.id}/read`, { upTo: c.latestId }));
    await ok(write(mia, 'Hi'));
    await told(gym);
    await readByGym(await withPerson(gym, mia.personId));
    expect(await statuses()).toEqual([['inbox', 'skipped', nothing]]);

    // Read, and then something new came, which has a notification of its own.
    await ok(write(mia, 'Still there?'));
    await told(gym);
    await readByGym(await withPerson(gym, mia.personId));
    await ok(write(mia, 'Hello?'));
    await told(gym);
    expect((await statuses()).slice(1)).toEqual([['inbox', 'skipped', nothing], ['inbox', 'sent', null]]);

    await ok(reply(gym, await withPerson(gym, mia.personId), { channel: 'app', body: 'Yes' }));
    await told(gym);
    await ok(my(mia, 'POST', '/read', { upTo: (await ok(my(mia, 'GET'))).messages.at(-1).id }));
    expect((await statuses()).at(-1)).toEqual(['messages', 'skipped', nothing]);
  });

  it('stop when very many people write at once', async () => {
    const gym = await gymWith();
    await phone(gym);
    for (let i = 0; i < 22; i++) await text(gym, number(), 'Hello');
    expect(await told(gym)).toHaveLength(20);
  });

  it('go to a member the gym answered, or the guardian of a child, once until it is read', async () => {
    const gym = await gymWith();
    const mia = await addMemberWithAccount(h, gym.orgId);
    await phone(mia);
    await ok(write(mia, 'Hi'));
    const answer = async (personId: string) => {
      await ok(reply(gym, await withPerson(gym, personId), { channel: 'app', body: 'A private answer' }));
      return told(gym);
    };
    await answer(mia.personId);
    expect(await answer(mia.personId)).toEqual([mia.userId]);
    const [sent] = await pushes(gym);
    expect(sent).toMatchObject({ subject: 'Iron Works has answered you', push_kind: 'messages', push_link: { as: 'member', to: 'messages' } });
    expect(sent!.body_text).not.toContain('private');
    expect((await read(gym, (await withPerson(gym, mia.personId)).id)).thread.items.every((i: Json) => i.kind === 'message')).toBe(true);
  });
});
