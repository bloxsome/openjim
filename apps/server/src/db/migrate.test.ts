import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import pg from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../test/databases.js';
import { migrate } from './migrate.js';

const DIR = join(import.meta.dirname, 'migrations');
const files = (await readdir(DIR)).filter((f) => f.endsWith('.sql')).sort();

let database: TestDatabase;
let client: pg.Client;
beforeEach(async () => {
  database = await createTestDatabase({ empty: true });
  client = new pg.Client({ connectionString: database.url });
  await client.connect();
});
afterEach(async () => {
  await client.end();
  await database.drop();
});
const query = async (sql: string, params: unknown[] = []) => (await client.query(sql, params)).rows;
const recorded = async () => (await query('select name from schema_migrations order by name')).map((r) => r.name);

/** Bring the database to where an installation of that time stands. */
async function applyUpTo(last: string) {
  await query('create table schema_migrations (name text primary key, applied_at timestamptz not null default now())');
  for (const file of files.filter((f) => f <= last)) {
    await query(await readFile(join(DIR, file), 'utf8'));
    await query('insert into schema_migrations (name) values ($1)', [file]);
  }
}

describe('migrations', () => {
  it('apply once and in order, however many servers start at the same time', async () => {
    const applied = await Promise.all([migrate(database.url), migrate(database.url), migrate(database.url)]);
    expect(applied.filter((a) => a.length)).toEqual([files]);
    expect(await recorded()).toEqual(files);
    expect(await migrate(database.url)).toEqual([]);
  });

  it('upgrade a gym that has been running since the first version', async () => {
    await applyUpTo('0001_foundation.sql');
    const [org] = await query("insert into orgs (name) values ('Iron Works!') returning id");
    const role = async (name: string, permissions: string[], isOwner = false) =>
      query('insert into roles (org_id, name, is_owner, permissions) values ($1, $2, $3, $4)', [org.id, name, isOwner, permissions]);
    await role('Owner', [], true);
    await role('Admin', ['org.update']);
    await role('Front desk', ['people.manage']);
    await role('Coach', ['member.read']);

    expect(await migrate(database.url)).toEqual(files.slice(1));
    expect(await query('select slug from orgs')).toEqual([{ slug: `iron-works-${org.id.slice(0, 6)}` }]);
    expect(await query('select name, permissions from roles order by name')).toEqual([
      { name: 'Admin', permissions: ['org.update', 'message.read', 'message.send', 'message.manage', 'checkin.manage', 'workout.manage', 'result.manage', 'retail.sell', 'retail.manage', 'report.read', 'report.money', 'inbox.read', 'inbox.reply'] },
      { name: 'Coach', permissions: ['member.read'] },
      { name: 'Front desk', permissions: ['people.manage', 'message.read', 'message.send', 'retail.sell', 'inbox.read', 'inbox.reply'] },
      { name: 'Owner', permissions: [] },
    ]);
  });

  it('leave nothing of one that fails, so that it can be run again', async () => {
    await applyUpTo('0001_foundation.sql');
    // In the way of a table that 0002 creates after it has already changed others.
    await query('create table people (id int)');
    await expect(migrate(database.url)).rejects.toThrow('Migration 0002_run_a_gym.sql failed: relation "people" already exists');
    expect(await recorded()).toEqual(['0001_foundation.sql']);
    expect(await query("select 1 from information_schema.columns where table_name = 'orgs' and column_name = 'slug'")).toEqual([]);
    await query('drop table people');
    expect(await migrate(database.url)).toEqual(files.slice(1));
  });

  it('work out when leads were added, and which message someone unsubscribed from', async () => {
    await applyUpTo(files.filter((f) => f < '0030').at(-1)!);
    const [org] = await query("insert into orgs (name, slug) values ('Iron Works', 'iron') returning id");
    const person = async (name: string, fields: object = {}): Promise<string> => {
      const row = { org_id: org.id, first_name: name, last_name: 'Smith', status: 'lead', created_at: '2024-01-10T12:00:00Z', ...fields };
      const keys = Object.keys(row);
      return (await query(`insert into people (${keys.join(', ')}) values (${keys.map((_, i) => `$${i + 1}`).join(', ')}) returning id`, Object.values(row)))[0].id;
    };
    await person('Added');
    await person('Joined', { status: 'active', lead_converted_at: '2024-02-01T12:00:00Z' });
    await person('Member', { status: 'active' });
    const back = await person('Back', { lead_converted_at: '2024-02-01T12:00:00Z' });
    await query("insert into outbox_events (org_id, type, payload, occurred_at) values ($1, 'lead.created', $2, '2024-06-01T12:00:00Z')", [org.id, { personId: back }]);
    const message = async (key: string, category: string, sentAt: string): Promise<string> =>
      (await query(
        "insert into messages (org_id, person_id, channel, category, recipient, body_text, idempotency_key, status, sent_at) values ($1, $2, 'email', $3, 'a@example.com', '', $4, 'sent', $5) returning id",
        [org.id, back, category, key, sentAt],
      ))[0].id;
    await message('older', 'marketing', '2024-05-01T12:00:00Z');
    const last = await message('last', 'marketing', '2024-05-02T12:00:00Z');
    await message('receipt', 'transactional', '2024-05-03T12:00:00Z');
    await message('after', 'marketing', '2024-05-05T12:00:00Z');
    for (const source of ['signup', 'unsubscribe_link']) {
      await query("insert into message_consents (org_id, person_id, channel, category, granted, source, created_at) values ($1, $2, 'email', 'marketing', $3, $4, '2024-05-04T12:00:00Z')", [org.id, back, source === 'signup', source]);
    }

    await migrate(database.url);
    expect(await query("select first_name, to_char(lead_since at time zone 'UTC', 'YYYY-MM-DD') as since from people order by first_name")).toEqual([
      { first_name: 'Added', since: '2024-01-10' }, { first_name: 'Back', since: '2024-06-01' }, { first_name: 'Joined', since: '2024-01-10' }, { first_name: 'Member', since: null },
    ]);
    expect(await query('select source, message_id from message_consents order by source')).toEqual([{ source: 'signup', message_id: null }, { source: 'unsubscribe_link', message_id: last }]);
  });

  it('begin the inbox with what staff wrote so far, under the person it was about', async () => {
    await applyUpTo(files.filter((f) => f < '0049').at(-1)!);
    const [org] = await query("insert into orgs (name, slug) values ('Iron Works', 'iron') returning id");
    const person = async (name: string) => (await query("insert into people (org_id, first_name, last_name) values ($1, $2, 'Lee') returning id", [org.id, name]))[0].id as string;
    const [guardian, child] = [await person('Pat'), await person('Kim')];
    const message = (key: string, channel: string, body: string, at: string) =>
      query(
        "insert into messages (org_id, person_id, channel, category, recipient, subject, body_text, idempotency_key, status, created_at) values ($1, $2, $3, 'transactional', 'x', $4, $5, $6, 'sent', $7)",
        [org.id, guardian, channel, channel === 'email' ? 'Hello' : null, body, key, at],
      );
    await message(`direct:${child}:1`, 'email', 'First\n\n--\n\nstill mine\n\n--\n\nSent by Iron Works\n\nMain Street', '2024-05-01T12:00:00Z');
    await message(`direct:${child}:2`, 'sms', 'Second', '2024-05-02T12:00:00Z');
    await message('invoice.paid:3', 'email', 'Receipt', '2024-05-03T12:00:00Z');
    // Somebody who has deleted their account since, which has emptied what they were sent.
    const gone = await person('Zeb');
    await message(`direct:${gone}:4`, 'sms', '', '2024-05-04T12:00:00Z');
    await query("update messages set recipient = '' where idempotency_key like $1", [`direct:${gone}:%`]);
    await query('update people set deleted_at = now() where id = $1', [gone]);
    await migrate(database.url);
    expect(await query("select c.person_id, c.status, c.unread_since, to_char(c.last_message_at at time zone 'UTC', 'YYYY-MM-DD') as last, m.body, m.for_guardians from conversations c join conversation_messages m on m.conversation_id = c.id order by m.created_at")).toEqual([
      { person_id: child, status: 'done', unread_since: null, last: '2024-05-02', body: 'First\n\n--\n\nstill mine', for_guardians: true },
      { person_id: child, status: 'done', unread_since: null, last: '2024-05-02', body: 'Second', for_guardians: true },
    ]);
  });

  it('carry the records of gyms that have run since the first release through unchanged', async () => {
    await applyUpTo('0009_automations.sql');
    await query("set fill.gyms = 3; set fill.big_gym_people = 60; set fill.gym_people = 25; set fill.days = 250; set fill.visits_per_week = 3");
    await query(await readFile(join(import.meta.dirname, '../test/first-release-data.sql'), 'utf8'));
    const columns = await query(`
      select table_name as "table", string_agg(quote_ident(column_name), ', ' order by ordinal_position) as "columns" from information_schema.columns
      where table_schema = 'public' and table_name <> 'schema_migrations' and (table_name, column_name) <> ('roles', 'permissions') group by table_name`);
    /** Every row of every table, by the columns it had at the start. */
    const contents = async () => {
      const found: Record<string, unknown> = {};
      for (const { table, columns: own } of columns) {
        [found[table]] = await query(`select count(*)::int as rows, md5(string_agg(t.line, E'\\n' order by t.line)) as content from (select row(${own})::text as line from ${table}) t`);
      }
      return found;
    };
    const before = await contents();
    expect(before).toMatchObject(Object.fromEntries(['invoices', 'payments', 'refunds', 'subscriptions', 'reservations', 'checkins', 'messages'].map((t) => [t, { rows: expect.toSatisfy((n) => n > 5) }])));

    await migrate(database.url);
    expect(await contents()).toEqual(before);

    const count = async (from: string) => (await query(`select count(*)::int as n from ${from}`))[0].n;
    // Each invoice has one line, for all of it and without tax.
    expect(await count('invoice_lines')).toBe((before.invoices as { rows: number }).rows);
    expect(await count('invoices i left join invoice_lines l on l.invoice_id = i.id where l.amount is distinct from i.amount or i.tax_amount <> 0 or l.tax_amount <> 0')).toBe(0);
    // Memberships go on being billed on the same dates, for the same plans, and plans admit to what they did.
    expect(await count("subscriptions where billing_timezone <> 'UTC' or num_nonnulls(billing_anchor, billing_day) > 0")).toBe(0);
    expect(await count("invoice_lines l join invoices i on i.id = l.invoice_id left join subscriptions s on s.id = i.subscription_id where l.kind <> 'plan' or l.plan_id is distinct from s.plan_id")).toBe(0);
    expect(await count('plans where not all_classes or not open_gym or trial or hold_fee_amount > 0 or tax_rate_id is not null')).toBe(0);
    // Money counts on the day the invoice was paid.
    expect(await count("payments p join invoices i on i.id = p.invoice_id where p.settled_at is distinct from case when p.status = 'succeeded' then i.paid_at end")).toBe(0);

    // A booking had its spot from the start, unless the person first waited for it.
    const spots = await query(`
      select w.id is not null as waited, count(*)::int as n,
        count(*) filter (where r.booked_at = case when w.id is null then r.created_at else p.occurred_at end)::int as known, count(r.booked_at)::int as booked
      from reservations r
      left join outbox_events w on w.type = 'reservation.waitlisted' and w.payload ->> 'reservationId' = r.id::text
      left join outbox_events p on p.type = 'reservation.promoted' and p.payload ->> 'reservationId' = r.id::text
      group by 1 order by 1`);
    expect(spots).toEqual([false, true].map((waited) => ({ waited, n: expect.toSatisfy((n) => n > 5), known: spots[Number(waited)]!.booked, booked: expect.any(Number) })));
    expect(spots[0]!.booked).toBe(spots[0]!.n);
    expect(await count("reservations where (status = 'booked' and booked_at is null) or (status = 'waitlisted' and booked_at is not null)")).toBe(0);
  }, 30_000);

  it('put every table with an org_id behind row-level security', async () => {
    await migrate(database.url);
    const open = await query(`
      select c.relname as table from pg_class c
      join pg_attribute a on a.attrelid = c.oid and a.attname = 'org_id'
      where c.relkind = 'r' and c.relnamespace = 'public'::regnamespace and not c.relrowsecurity`);
    expect(open).toEqual([]);
  });
});
