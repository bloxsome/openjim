import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { addMemberWithAccount, addStaff, harnessForFile, registerOwner, unique, whileLocked, type Actor } from '../../test/harness.js';
import { membershipKit } from '../../test/memberships.js';

/** What becomes of conversations and phones when someone deletes their account. The rest is in account-deletion.test.ts. */

const h = harnessForFile();
const { rows, ok } = membershipKit(h);

type Json = Record<string, any>;
type Member = Actor & { personId: string; email: string };

let digits = 1_000_000 + Math.floor(Math.random() * 8_000_000);
const number = () => `+1555${++digits}`;

const remove = (who: Actor, password = 'member long password') => h.app.inject({ method: 'POST', url: '/v1/me/deletion', headers: who.headers, payload: { password } });
async function deleted(who: Actor, password?: string) {
  const res = await remove(who, password);
  expect(res.statusCode, res.body).toBe(204);
}
const text = (gym: Actor, from: string, body: string) => {
  const { headers, rawBody } = h.sms.signWebhook([{ type: 'inbound', providerMessageId: randomUUID(), from, to: '+15559990000', body }]);
  return h.app.inject({ method: 'POST', url: `/v1/webhooks/sms/fake-sms/${gym.orgId}`, headers: { 'content-type': 'application/json', ...(headers as Record<string, string>) }, payload: rawBody });
};
const email = (to: string, from: string, body: string) => {
  const { headers, rawBody } = h.email.signWebhook([
    { type: 'inbound', providerMessageId: randomUUID(), from, to: [to], subject: 'Re: Hello', attachments: 0, content: { text: body, automatic: false } },
  ]);
  return h.app.inject({ method: 'POST', url: '/v1/webhooks/email/fake-email', headers: { 'content-type': 'application/json', ...(headers as Record<string, string>) }, payload: rawBody });
};
const write = (who: Actor, body: string, about?: string) =>
  h.app.inject({
    method: 'POST', url: `/v1/my/orgs/${who.orgId}/conversation/messages`,
    headers: { ...who.headers, ...(about ? { 'x-person-id': about } : {}) }, payload: { requestId: randomUUID(), body },
  });
const reply = (who: Actor, id: string, body: string, channel = 'sms', seen: string | null = null) =>
  h.app.inject({ method: 'POST', url: `/v1/orgs/${who.orgId}/conversations/${id}/replies`, headers: who.headers, payload: { requestId: randomUUID(), channel, body, seen } });
const register = (who: Actor, token = `FakePush[phone-${unique()}]`) =>
  h.app.inject({ method: 'PUT', url: '/v1/me/device', headers: who.headers, payload: { service: 'fake-push', token, platform: 'ios' } });

async function gym() {
  const owner = await registerOwner(h);
  await ok(owner, 'PATCH', '/messaging', { quietStart: '00:00', quietEnd: '00:00', memberMessages: true });
  return owner;
}
async function member(g: Actor, phone: string | null = number()): Promise<Member & { phone: string | null }> {
  const m = await addMemberWithAccount(h, g.orgId);
  await rows('update people set phone = $2 where id = $1', m.personId, phone);
  return { ...m, phone };
}
const conversationWith = async (g: Actor, personId: string): Promise<string> => (await ok<Json>(g, 'PUT', `/people/${personId}/conversation`)).id;
const read = (g: Actor, id: string) => ok<Json>(g, 'GET', `/conversations/${id}`);
const list = (g: Actor) => ok<Json[]>(g, 'GET', '/conversations?status=all');
const bodies = (c: Json) => c.thread.items.map((i: Json) => i.body);

/** Every table with a row that has one of these in it. */
async function tablesWith(...values: string[]): Promise<string[]> {
  const found: string[] = [];
  for (const { name } of await rows("select tablename as name from pg_tables where schemaname = 'public'")) {
    const [hit] = await rows(`select 1 from public.${name} t where exists (select 1 from unnest($1::text[]) v where position(lower(v) in lower(to_jsonb(t)::text)) > 0) limit 1`, values);
    if (hit) found.push(name);
  }
  return found;
}

describe('deleting an account', () => {
  it('takes the conversation along, with the numbers that were only theirs and what staff were told', async () => {
    const g = await gym();
    await ok(g, 'PUT', '/inbox/notices', { emailMe: true });
    const [mia, linked, early] = [await member(g), number(), number()];
    // From before the gym knew whose number it was, and never said since.
    await text(g, early, 'early words');
    await reply(g, (await list(g))[0]!.id, 'who are you');
    await h.processEvents(g.orgId);
    await rows('update people set phone = $2 where id = $1', mia.personId, early);
    // Linked by staff, after a notice that names the number.
    await text(g, linked, 'linked words');
    await h.processEvents(g.orgId);
    const { id } = (await list(g)).find((c) => c.phone === linked)!;
    await ok(g, 'POST', `/conversations/${id}/link`, { personId: mia.personId });
    await write(mia, 'app words');
    await h.processEvents(g.orgId);
    await h.deliverMessages(g.orgId);
    expect((await tablesWith(early, linked)).toSorted()).toEqual(['conversation_messages', 'conversation_numbers', 'conversations', 'messages', 'outbox_events', 'people']);

    await deleted(mia);
    expect(await tablesWith(early, linked, 'early words', 'linked words', 'app words', 'who are you')).toEqual([]);
    expect(await list(g)).toEqual([]);
    expect(await rows('select 1 from conversations where org_id = $1', g.orgId)).toEqual([]);
  });

  it('leaves what others wrote, and a number that others have too', async () => {
    const g = await gym();
    const shared = number();
    const [zeb, pat] = [await member(g, shared), await member(g)];
    const other = await ok<Json>(g, 'POST', '/people', { firstName: 'Ann', lastName: 'Lee', phone: shared });
    await text(g, shared, 'from one of the two');
    const family = await ok<Json>(g, 'POST', '/families', { personId: zeb.personId, role: 'guardian', with: { newPerson: { firstName: 'Kim', lastName: 'Lee' }, role: 'child' } });
    await ok(g, 'POST', `/families/${family.id}/members`, { personId: pat.personId, role: 'guardian' });
    const child = family.people.find((p: Json) => p.role === 'child').personId;
    const id = await conversationWith(g, child);
    expect((await write(zeb, 'words of Zeb', child)).statusCode).toBe(201);
    expect((await write(pat, 'words of Pat', child)).statusCode).toBe(201);
    // To the first guardian's number.
    expect((await reply(g, id, 'text to a guardian')).statusCode).toBe(201);
    expect((await reply(g, id, 'answer in the app', 'app')).statusCode).toBe(201);
    const [{ recipient }] = (await rows("select recipient from messages where org_id = $1 and body_text like '%text to a guardian'", g.orgId)) as [Json];
    expect(recipient).toBe(shared);

    await deleted(zeb);
    const c = await read(g, id);
    expect(bodies(c)).toEqual(['words of Pat', 'answer in the app']);
    expect(c).toMatchObject({ unread: true, person: { name: 'Kim Lee' } });
    expect((await list(g)).map((x) => x.phone ?? x.person.name).toSorted()).toEqual([shared, 'Kim Lee'].toSorted());
    expect(await tablesWith('words of Zeb', 'text to a guardian')).toEqual([]);
    expect(await rows('select phone from people where id = $1', other.id)).toEqual([{ phone: shared }]);
  });

  it('is not undone by what comes in later', async () => {
    const g = await gym();
    const mia = await member(g);
    const id = await conversationWith(g, mia.personId);
    expect((await reply(g, id, 'Shall we call you?', 'email')).statusCode).toBe(201);
    await h.deliverMessages(g.orgId);
    const address = h.email.sent.findLast((s) => s.input.to.address === mia.email)!.input.replyTo!;
    expect(address).toMatch(/^reply\+/);
    await deleted(mia);

    expect((await email(address, mia.email, 'by email')).statusCode).toBe(204);
    expect((await write(mia, 'in the app')).statusCode).toBe(401);
    expect((await register(mia)).statusCode).toBe(401);
    expect(await list(g)).toEqual([]);
    // A text is one from a number like any other, which nobody is known by.
    expect((await text(g, mia.phone!, 'by text')).statusCode).toBe(204);
    expect(await list(g)).toMatchObject([{ person: null, phone: mia.phone }]);
    const refused = [
      await h.app.inject({ method: 'PUT', url: `/v1/orgs/${g.orgId}/people/${mia.personId}/conversation`, headers: g.headers }),
      await h.app.inject({ method: 'POST', url: `/v1/orgs/${g.orgId}/conversations/${(await list(g))[0]!.id}/link`, headers: g.headers, payload: { personId: mia.personId } }),
    ];
    expect(refused.map((r) => [r.statusCode, r.json().error.code])).toEqual([[409, 'person_deleted'], [409, 'person_deleted']]);
    expect(await rows('select 1 from conversations where person_id = $1', mia.personId)).toEqual([]);
  });

  it('leaves nothing behind that is written at that moment, and nobody waits for the other', async () => {
    const g = await gym();
    for (let i = 0; i < 6; i++) {
      const mia = await member(g);
      const pat = await member(g);
      const family = await ok<Json>(g, 'POST', '/families', { personId: pat.personId, role: 'guardian', with: { newPerson: { firstName: 'Kim', lastName: 'Lee' }, role: 'child' } });
      await ok(g, 'POST', `/families/${family.id}/members`, { personId: mia.personId, role: 'guardian' });
      const child = family.people.find((p: Json) => p.role === 'child').personId;
      const [id, about] = [await conversationWith(g, mia.personId), await conversationWith(g, child)];
      await text(g, mia.phone!, 'before');
      const [res, ...others] = await Promise.all([
        remove(mia),
        text(g, mia.phone!, 'words of Mia'),
        write(mia, 'words of Mia'),
        write(mia, 'words of Mia', child),
        write(pat, 'words of Pat', child),
        reply(g, id, 'words to Mia'),
        reply(g, about, 'words to both', 'app'),
        register(mia),
      ]);
      expect(others.filter((r) => r.statusCode >= 500).map((r) => r.body)).toEqual([]);
      if (res.statusCode !== 204) await deleted(mia);
      expect(await rows('select 1 from conversations where person_id = $1', mia.personId)).toEqual([]);
      expect(await rows("select 1 from conversation_messages where author_person_id = $1 or body = 'words to Mia'", mia.personId)).toEqual([]);
      expect(await rows('select 1 from push_devices where user_id = $1', mia.userId)).toEqual([]);
      expect(await rows("select 1 from messages where person_id = $1 and (recipient <> '' or status = 'queued')", mia.personId)).toEqual([]);
      expect(bodies(await read(g, about))).toContain('words of Pat');
    }
    expect(h.errors).toEqual([]);
  });

  it('ends the notifications, and takes along those about them on other phones', async () => {
    const g = await gym();
    const [mia, pat] = [await member(g), await member(g)];
    const [token, others] = [`FakePush[phone-${unique()}]`, `FakePush[phone-${unique()}]`];
    await register(mia, token);
    await register(pat, others);
    await h.app.inject({ method: 'PATCH', url: `/v1/my/orgs/${g.orgId}/push-preferences`, headers: mia.headers, payload: { bookings: false } });
    // To Pat about Mia, as for a child, and to Mia.
    await h.db.withOrg(g.orgId, async (tx) => {
      const booked = { data: { class: { name: 'Strength', date: 'Monday', time: '10:00', location: 'Main' }, link: { url: 'https://x.example' } } };
      await h.messenger.enqueue(tx, g.orgId, { template: { key: 'booking.promoted' }, personId: pat.personId, aboutPersonId: mia.personId, key: 'booking.promoted:1', push: { id: randomUUID() }, ...booked });
      await h.messenger.enqueue(tx, g.orgId, { template: { key: 'inbox.answer' }, personId: mia.personId, key: 'inbox.answer:2', data: booked.data });
    });
    const pushes = () => rows("select user_id, status, subject, body_text, push_link from messages where org_id = $1 and channel = 'push'", g.orgId);
    expect(await pushes()).toHaveLength(2);
    await deleted(mia);
    await h.deliverMessages(g.orgId);
    expect(await pushes()).toEqual([{ user_id: pat.userId, status: 'canceled', subject: null, body_text: '', push_link: {} }]);
    expect(h.push.sent.filter((s) => [token, others].includes(s.input.token))).toEqual([]);
    expect(await tablesWith(token)).toEqual([]);
    expect(await rows('select 1 from push_preferences where user_id = $1', mia.userId)).toEqual([]);
  });

  it('waits for a notification that is being sent, which does not wait for it', async () => {
    const g = await gym();
    const mia = await member(g);
    await register(mia);
    await h.db.withOrg(g.orgId, (tx) =>
      h.messenger.push.notify(tx, g.orgId, { to: { personId: mia.personId }, kind: 'bookings', title: 'Hello', body: 'x', opens: { as: 'member', to: 'bookings' }, key: 'a' }),
    );
    await whileLocked(
      h,
      (c) => c.query('select 1 from push_devices where user_id = $1 for key share', [mia.userId]),
      () => deleted(mia),
      (c) => c.query("update messages set status = 'sent' where user_id = $1", [mia.userId]),
    );
    expect(await rows('select 1 from push_devices where user_id = $1', mia.userId)).toEqual([]);
    expect(await rows("select 1 from messages where user_id = $1 and recipient <> ''", mia.userId)).toEqual([]);
  });

  it('of someone on the staff leaves their answers to members, without saying whose they are', async () => {
    const g = await gym();
    const sam = await addStaff(h, g, 'Front desk');
    const mia = await member(g);
    const id = await conversationWith(g, mia.personId);
    await ok(g, 'PATCH', `/conversations/${id}`, { assignedTo: sam.userId });
    await ok(sam, 'PUT', '/inbox/notices', { emailMe: true });
    expect((await reply(sam, id, 'See you', 'app')).statusCode).toBe(201);
    await deleted(sam, 'another long password');
    const c = await read(g, id);
    expect(c).toMatchObject({ assignedTo: null });
    expect(c.thread.items).toMatchObject([{ body: 'See you', by: null }]);
    expect(await rows('select 1 from inbox_notices where org_id = $1', g.orgId)).toEqual([]);
  });
});
