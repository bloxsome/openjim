import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { addMemberWithAccount, addStaff, refusal, registerOwner, harnessForFile, unique, orgCaller, type Actor } from '../../test/harness.js';
import { prepareBroadcast } from './broadcasts.js';
import { SKIP } from './objections.js';

const h = harnessForFile();

const call = orgCaller(h);

/** A gym that may send marketing. */
async function gym() {
  const owner = await registerOwner(h);
  await call(owner, 'PATCH', '/messaging', { postalAddress: '1 Main St' });
  return owner;
}

async function addPerson(owner: Actor, fields: object = {}, consent: object = { marketingEmail: true, marketingSms: true }) {
  const res = await call(owner, 'POST', '/people', { firstName: 'Pat', lastName: 'Person', email: `pat-${unique()}@example.com`, status: 'active', ...fields });
  expect(res.statusCode).toBe(201);
  const person = res.json() as { id: string; email: string };
  await call(owner, 'PATCH', `/people/${person.id}/messaging`, consent);
  return person;
}

/** Many people at once, all agreeing to marketing email. */
const addCrowd = (owner: Actor, count: number) =>
  h.db.pool.query(
    `with p as (insert into people (org_id, first_name, last_name, email, status)
       select $1::uuid, 'Crowd', n::text, 'crowd-' || n || '-' || $1::text || '@example.com', 'active' from generate_series(1, $2::int) n returning org_id, id)
     insert into message_consents (org_id, person_id, channel, category, granted, source) select org_id, id, 'email', 'marketing', true, 'staff' from p`,
    [owner.orgId, count],
  );

const EMAIL = { channel: 'email', subject: 'Open day', body: 'Hi {{person.firstName}}, come along' };
const create = (actor: Actor, fields: object = {}) => call(actor, 'POST', '/broadcasts', { requestId: randomUUID(), name: 'Open day', filter: {}, message: EMAIL, ...fields });
const read = async (owner: Actor, id: string) => (await call(owner, 'GET', `/broadcasts/${id}`)).json();
const audience = async (owner: Actor, filter: object, channel = 'email') => (await call(owner, 'POST', '/broadcasts/audience', { channel, filter })).json();
const written = async (id: string) => (await h.db.pool.query('select count(*)::int as n from messages where broadcast_id = $1', [id])).rows[0].n as number;

describe('audience and send', () => {
  it('counts exactly what the send then does', async () => {
    const owner = await gym();
    // Blocks on the shared number apply to every gym, so the numbers must be new on every run.
    const base = Number(String(Date.now()).slice(-7));
    const phone = (n: number) => `+1212${String((base + n) % 10_000_000).padStart(7, '0')}`;
    await addPerson(owner, { firstName: 'Parent', phone: phone(0) });
    await addPerson(owner, { firstName: 'Child', phone: phone(0) });
    await addPerson(owner, { phone: phone(1) }, { marketingSms: false });
    await addPerson(owner, { phone: phone(2) });
    await addPerson(owner, { phone: phone(3) });
    await addPerson(owner, { phone: 'ask at desk' });
    await h.db.pool.query("insert into message_suppressions (org_id, channel, address, reason) values ($1, 'sms', $2, 'manual'), (null, 'sms', $3, 'stop')", [owner.orgId, phone(2), phone(3)]);
    await h.db.pool.query("insert into org_messaging_settings (org_id, quiet_start, quiet_end) values ($1, '00:00', '00:00') on conflict (org_id) do update set quiet_start = '00:00', quiet_end = '00:00'", [owner.orgId]);

    const preview = await audience(owner, {}, 'sms');
    expect(preview).toMatchObject({ total: 6, reachable: 1 });
    expect(preview.sample).toHaveLength(5);
    const made = (await create(owner, { message: { channel: 'sms', body: 'Open day!' } })).json();
    expect(made).toMatchObject({ status: 'preparing', channel: 'sms', subject: null });
    await h.processEvents(owner.orgId);
    await h.deliverMessages(owner.orgId);
    const done = await read(owner, made.id);
    expect(done).toMatchObject({ status: 'done', counts: { pending: 0, sent: 1, skipped: 5 } });
    const sorted = (list: Array<{ reason: string }>) => [...list].sort((a, b) => a.reason.localeCompare(b.reason));
    expect(sorted(done.skipReasons)).toEqual(sorted(preview.skipped));
    expect(preview.skipped.map((s: { reason: string }) => s.reason).sort()).toEqual([SKIP.noConsent, SKIP.manual, SKIP.stop, SKIP.shared, SKIP.noPhone].sort());
    expect(h.sms.sent.filter((s) => s.input.to === phone(0))).toHaveLength(1);
  });

  it('leaves the link to the member page out for people without an account', async () => {
    const owner = await gym();
    const member = await addMemberWithAccount(h, owner.orgId);
    await call(owner, 'PATCH', `/people/${member.personId}/messaging`, { marketingEmail: true });
    const lead = await addPerson(owner, { status: 'lead' });
    const send = async (body: string) => {
      const { id } = (await create(owner, { message: { ...EMAIL, body } })).json();
      await h.processEvents(owner.orgId);
      const { rows } = await h.db.pool.query('select person_id, status, detail, body_text from messages where broadcast_id = $1', [id]);
      return (personId: string) => rows.find((r) => r.person_id === personId);
    };
    const invited = await send('Come along!\n\n[See what is on]({{gym.url}})');
    expect(invited(member.personId).body_text).toContain('See what is on: http://localhost:3000/member');
    expect(invited(lead.id).body_text).not.toMatch(/See what is on|\/member/);
    const onlyLink = await send('Book at {{gym.url}}');
    expect(onlyLink(member.personId).status).toBe('queued');
    expect(onlyLink(lead.id)).toMatchObject({ status: 'skipped', detail: SKIP.onlyLink });
  });

  it('filters by status, plan and last visit', async () => {
    const owner = await gym();
    const { rows: [location] } = await h.db.pool.query("insert into locations (org_id, name, timezone) values ($1, 'Main', 'UTC') returning id", [owner.orgId]);
    const { rows: [plan] } = await h.db.pool.query("insert into plans (org_id, name, kind, price_amount, currency, interval_unit, interval_count) values ($1, 'Unlimited', 'recurring', 100, 'USD', 'month', 1) returning id", [owner.orgId]);
    const visit = (personId: string, daysAgo: number) =>
      h.db.pool.query("insert into checkins (org_id, person_id, location_id, method, checked_in_at) values ($1, $2, $3, 'staff', now() - $4 * interval '1 day')", [owner.orgId, personId, location.id, daysAgo]);
    const subscribe = (personId: string, status: string) =>
      h.db.pool.query("insert into subscriptions (org_id, person_id, plan_id, status, price_amount, currency) values ($1, $2, $3, $4, 100, 'USD')", [owner.orgId, personId, plan.id, status]);
    const [regular, away, never, former] = [await addPerson(owner), await addPerson(owner), await addPerson(owner, { status: 'lead' }), await addPerson(owner, { status: 'inactive' })];
    await visit(regular.id, 40);
    await visit(regular.id, 2);
    await visit(away.id, 40);
    await visit(former.id, 90);
    await subscribe(regular.id, 'active');
    await subscribe(away.id, 'past_due');
    await subscribe(former.id, 'canceled');
    const who = async (filter: object) => (await audience(owner, filter)).sample.map((s: { personId: string }) => s.personId).sort();
    const ids = (...people: Array<{ id: string }>) => people.map((p) => p.id).sort();
    expect(await who({})).toEqual(ids(regular, away, never, former));
    expect(await who({ personStatus: ['lead', 'inactive'] })).toEqual(ids(never, former));
    expect(await who({ planIds: [plan.id] })).toEqual(ids(regular, away));
    expect(await who({ noCheckinDays: 30 })).toEqual(ids(away, never, former));
    expect(await who({ checkedInWithinDays: 30 })).toEqual(ids(regular));
    expect(await who({ planIds: [plan.id], noCheckinDays: 30 })).toEqual(ids(away));
    expect((await create(owner, { filter: { planIds: [randomUUID()] } })).statusCode).toBe(400);
  });

  it('makes one broadcast per request and one message per person, always as marketing', async () => {
    const owner = await gym();
    const person = await addPerson(owner);
    const refused = await addPerson(owner, {}, { marketingEmail: false });
    const template = (await call(owner, 'POST', '/message-templates', { name: 'News', category: 'transactional', ...EMAIL })).json();
    const requestId = randomUUID();
    const body = { requestId, message: undefined, templateId: template.id };
    const [a, b] = await Promise.all([create(owner, body), create(owner, body)]);
    expect([a.statusCode, b.statusCode]).toEqual([201, 201]);
    expect(b.json().id).toBe(a.json().id);
    // Neither someone who came later nor a later change to the template is part of it.
    await addPerson(owner);
    await call(owner, 'DELETE', `/message-templates/${template.id}`);
    await h.processEvents(owner.orgId);
    await prepareBroadcast(h, owner.orgId, a.json().id);
    await h.deliverMessages(owner.orgId);
    const log = (await call(owner, 'GET', `/messages?broadcastId=${a.json().id}`)).json();
    expect(log).toHaveLength(2);
    expect(log.find((m: { personId: string }) => m.personId === person.id)).toMatchObject({ status: 'sent', category: 'marketing' });
    expect(log.find((m: { personId: string }) => m.personId === refused.id)).toMatchObject({ status: 'skipped', detail: SKIP.noConsent });
    expect((await create(owner, body)).json().id).toBe(a.json().id);
    expect((await create(owner, { templateId: template.id })).statusCode).toBe(400);
  });

  it('says so when a request is repeated with something else in it, also once it is on its way', async () => {
    const owner = await gym();
    await addPerson(owner);
    const template = async (text: string) => (await call(owner, 'POST', '/message-templates', { name: text, category: 'marketing', ...EMAIL })).json().id;
    const [news, other] = [await template('News'), await template('Other')];
    for (const sent of [{ message: EMAIL }, { message: undefined, templateId: news }]) {
      const body = { requestId: randomUUID(), filter: { personStatus: ['active'], noCheckinDays: 30 }, ...sent };
      const { id } = (await create(owner, body)).json();
      // Neither what was sent nor who gets it depends on the order of the fields.
      expect((await create(owner, { ...body, filter: { noCheckinDays: 30, personStatus: ['active'] } })).json().id).toBe(id);
      const changed = [
        { filter: { personStatus: ['active'] } }, { name: 'Open evening' },
        { message: { ...EMAIL, body: 'Another text' }, templateId: undefined }, { message: undefined, templateId: other },
      ];
      const refused = async () => {
        for (const change of changed) expect(await refusal(create(owner, { ...body, ...change }))).toEqual([409, 'already_sent']);
      };
      await refused();
      if (sent.templateId) await call(owner, 'PATCH', `/message-templates/${news}`, { body: 'Reworded' });
      await h.processEvents(owner.orgId);
      await prepareBroadcast(h, owner.orgId, id);
      await refused();
      await call(owner, 'POST', `/broadcasts/${id}/cancel`);
      expect((await create(owner, body)).json()).toMatchObject({ id, status: 'canceled' });
    }
    expect((await call(owner, 'GET', '/broadcasts')).json()).toHaveLength(2);
  });
});

describe('preparing and canceling', () => {
  it('writes a large audience in batches, however many workers try', async () => {
    const owner = await gym();
    await addCrowd(owner, 450);
    const { id } = (await create(owner)).json();
    await Promise.all([prepareBroadcast(h, owner.orgId, id), prepareBroadcast(h, owner.orgId, id)]);
    expect(await read(owner, id)).toMatchObject({ status: 'sending', counts: { pending: 450 } });
  });

  it('continues an interrupted broadcast from the job', async () => {
    const owner = await gym();
    await addCrowd(owner, 250);
    const { id } = (await create(owner)).json();
    // As if the first batch had been written and the worker then died.
    await prepareBroadcast(h, owner.orgId, id);
    await h.db.pool.query('delete from messages where broadcast_id = $1 and person_id in (select id from people where org_id = $2 order by id offset 200)', [id, owner.orgId]);
    await h.db.pool.query("update broadcasts set status = 'preparing', cursor_person_id = (select id from people where org_id = $2 order by id offset 199 limit 1) where id = $1", [id, owner.orgId]);
    await h.runJob('messages.broadcasts');
    expect(await written(id)).toBe(200);
    await h.runJob('messages.broadcasts', new Date(Date.now() + 15 * 60_000));
    expect(await written(id)).toBe(250);
  });

  it('goes on with the other gyms when one broadcast cannot be prepared', async () => {
    const [broken, fine] = [await gym(), await gym()];
    for (const owner of [broken, fine]) await addPerson(owner);
    const [stuck, other] = [(await create(broken)).json().id as string, (await create(fine)).json().id as string];
    const withOrg = h.db.withOrg;
    h.db.withOrg = (orgId, fn) => (orgId === broken.orgId ? Promise.reject(new Error('lock timeout')) : withOrg(orgId, fn));
    const later = new Date(Date.now() + 15 * 60_000);
    try {
      await h.runJob('messages.broadcasts', later);
    } finally {
      h.db.withOrg = withOrg;
    }
    expect([await written(stuck), await written(other)]).toEqual([0, 1]);
    expect(h.errors).toContainEqual({ obj: expect.objectContaining({ broadcastId: stuck }), msg: 'could not prepare a broadcast' });
    await h.runJob('messages.broadcasts', later);
    expect(await written(stuck)).toBe(1);
  });

  it('stops what has not gone out, also while still preparing', async () => {
    const owner = await gym();
    await addCrowd(owner, 5);
    const cancel = (id: string) => call(owner, 'POST', `/broadcasts/${id}/cancel`);

    const early = (await create(owner)).json();
    expect((await cancel(early.id)).json().status).toBe('canceled');
    await h.processEvents(owner.orgId);
    expect(await written(early.id)).toBe(0);

    const half = (await create(owner)).json();
    await h.processEvents(owner.orgId);
    await h.messenger.deliverDue(new Date(Date.now() + 1000), 2, owner.orgId);
    // One was being sent when the cancel came, and came back to the queue afterwards.
    await h.db.pool.query("update messages set status = 'sending' where id = (select id from messages where broadcast_id = $1 and status = 'queued' limit 1)", [half.id]);
    expect((await cancel(half.id)).json()).toMatchObject({ status: 'canceled', counts: { sent: 2, canceled: 2, pending: 1 } });
    await h.db.pool.query("update messages set status = 'queued' where broadcast_id = $1 and status = 'sending'", [half.id]);
    await h.deliverMessages(owner.orgId);
    expect((await read(owner, half.id)).counts).toMatchObject({ sent: 2, canceled: 3, pending: 0 });
    expect((await cancel(half.id)).statusCode).toBe(200);

    const done = (await create(owner)).json();
    await h.processEvents(owner.orgId);
    await h.deliverMessages(owner.orgId);
    expect((await cancel(done.id)).statusCode).toBe(409);
    expect((await call(owner, 'GET', '/broadcasts?limit=2')).json().map((b: { id: string }) => b.id)).toEqual([done.id, half.id]);
  });
});

it('checks permissions and keeps gyms apart', async () => {
  const owner = await gym();
  const other = await gym();
  const coach = await addStaff(h, owner, 'Coach');
  const desk = await addStaff(h, owner, 'Front desk');
  const mine = await addPerson(owner);
  await addPerson(other);
  expect((await create(coach)).statusCode).toBe(403);
  expect((await call(coach, 'POST', '/broadcasts/audience', { channel: 'email', filter: {} })).statusCode).toBe(403);
  const made = (await create(desk)).json();
  expect(await audience(owner, {})).toMatchObject({ total: 1, sample: [{ personId: mine.id }] });
  await h.processEvents(owner.orgId);
  const { rows } = await h.db.pool.query('select org_id, person_id from messages where broadcast_id = $1', [made.id]);
  expect(rows).toEqual([{ org_id: owner.orgId, person_id: mine.id }]);
  expect((await call(other, 'GET', `/broadcasts/${made.id}`)).statusCode).toBe(404);
  expect((await call(other, 'POST', `/broadcasts/${made.id}/cancel`)).statusCode).toBe(404);
  expect((await call(other, 'GET', '/broadcasts')).json()).toEqual([]);
});
