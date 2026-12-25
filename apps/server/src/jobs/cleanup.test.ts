import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { registerOwner, startHarness, type Harness } from '../test/harness.js';

let h: Harness;
let orgId: string;
beforeAll(async () => {
  h = await startHarness();
  ({ orgId } = await registerOwner(h));
});
afterAll(() => h.close());
beforeEach(async () => void (await h.db.pool.query('delete from outbox_events')));

const DAY = 86_400_000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY);

/** An event that happened some days ago and was delivered, unless told otherwise. Returns its id. */
async function event(type: string, days: number, payload: object = {}, delivered = true): Promise<string> {
  const id = randomUUID();
  await h.db.pool.query('insert into outbox_events (id, org_id, type, payload, occurred_at, dispatched_at) values ($1, $2, $3, $4, $5, $6)', [
    id, orgId, type, payload, daysAgo(days), delivered ? daysAgo(days) : null,
  ]);
  return id;
}
const left = async () => (await h.db.pool.query('select id from outbox_events')).rows.map((r) => r.id as string).sort();

it('deletes events after a year, and never one that was not delivered', async () => {
  await event('checkin.created', 366);
  const kept = [await event('checkin.created', 364), await event('checkin.created', 0), await event('checkin.created', 400, {}, false)];
  await h.runJob('cleanup.daily');
  expect(await left()).toEqual(kept.sort());
});

it('keeps the last thing that was said about a person before that, which tells a new member from one who edits their profile', async () => {
  const [mia, noa] = [randomUUID(), randomUUID()];
  await event('person.created', 900, { personId: mia, status: 'lead' });
  const kept = [
    await event('person.updated', 500, { personId: mia, status: 'lead' }),
    await event('person.updated', 3, { personId: mia, status: 'active' }),
    await event('person.created', 800, { personId: noa, status: 'active' }),
  ];
  // Another kind of event about them does not count.
  await event('checkin.created', 400, { personId: noa });
  await h.runJob('cleanup.daily');
  expect(await left()).toEqual(kept.sort());
  await h.runJob('cleanup.daily');
  expect(await left()).toEqual(kept.sort());
});

it('gets through more than one batch', async () => {
  await h.db.pool.query("insert into outbox_events (org_id, type, payload, occurred_at, dispatched_at) select $1, 'checkin.created', '{}', $2, $2 from generate_series(1, 5001)", [orgId, daysAgo(400)]);
  await h.runJob('cleanup.daily');
  expect(await left()).toEqual([]);
});

it('deletes sessions that have expired, and signs nobody else out', async () => {
  const owner = await registerOwner(h);
  await h.db.pool.query("insert into sessions (user_id, token_hash, expires_at) values ($1, 'old', now() - interval '1 minute')", [owner.userId]);
  await h.runJob('cleanup.daily');
  expect((await h.db.pool.query("select 1 from sessions where token_hash = 'old'")).rows).toEqual([]);
  expect((await h.app.inject({ method: 'GET', url: '/v1/me', headers: owner.headers })).statusCode).toBe(200);
});
