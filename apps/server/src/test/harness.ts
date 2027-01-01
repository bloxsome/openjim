import {
  CommerceRegistry,
  FakeCommerceProvider,
  FakeEmailProvider,
  FakePaymentProvider,
  FakePushProvider,
  FakeSmsProvider,
  MessagingRegistry,
  PaymentProviderRegistry,
  type CommerceProvider,
  type EmailProvider,
  type PaymentProvider,
  type PushProvider,
  type SmsProvider,
} from '@openjim/provider-kit';
import type { DomainEvent } from '@openjim/contracts';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import type { PoolClient } from 'pg';
import { afterAll, beforeAll, expect, vi } from 'vitest';
import { buildApp } from '../app.js';
import { loadConfig } from '../config.js';
import { createDatabase, type Database } from '../db/client.js';
import { builtInSubscribers, wants } from '../events/subscribers.js';
import { scheduledJobs, type JobDeps } from '../jobs/index.js';
import { hashPassword } from '../lib/crypto.js';
import { syncNext } from '../modules/commerce/sync.js';
import { createMessenger, type Messenger } from '../modules/messaging/messenger.js';
import { createTestDatabase } from './databases.js';

export const ORIGIN = 'http://localhost:3000';

export interface Harness {
  app: FastifyInstance;
  db: Database;
  databaseUrl: string;
  fake: FakePaymentProvider;
  payments: PaymentProviderRegistry;
  /** Everything "sent" through the server's shared sender. */
  email: FakeEmailProvider;
  sms: FakeSmsProvider;
  push: FakePushProvider;
  messenger: Messenger;
  /** The till outside OpenJim that every gym could connect. */
  register: FakeCommerceProvider;
  /**
   * Hand this organization's events to the built-in subscribers, as the worker
   * would. Each event is handled once per harness.
   */
  processEvents(orgId: string): Promise<void>;
  /** What was logged as an error. */
  errors: Array<{ obj: object; msg: string }>;
  /** Send this organization's due messages (null: account messages). */
  deliverMessages(orgId: string | null, now?: Date): Promise<number>;
  /** Hand over this organization's events, then compare it with its outside till for as long as that is due. */
  syncCommerce(orgId: string, now?: Date): Promise<void>;
  /** Run a scheduled job by name as if the clock read `now`. */
  runJob(name: string, now?: Date): Promise<void>;
  close(): Promise<void>;
}

export interface HarnessOptions {
  /** Extra payment providers to install next to the fake one. */
  providers?: PaymentProvider[];
  commerceProviders?: CommerceProvider[];
  messagingProviders?: Array<EmailProvider | SmsProvider | PushProvider>;
  /** Extra settings, e.g. SECRETS_KEY. */
  env?: Record<string, string>;
  /** Another server of the test, to run this one on its database, e.g. with other settings. Close this one first. */
  sameDatabaseAs?: Harness;
}

/** Start the API against a database of its own, and close() it afterwards. A test file that needs one for all its tests calls harnessForFile. */
export async function startHarness(options: HarnessOptions = {}): Promise<Harness> {
  const database = options.sameDatabaseAs ? { url: options.sameDatabaseAs.databaseUrl, drop: async () => {} } : await createTestDatabase();
  const config = loadConfig({ NODE_ENV: 'test', DATABASE_URL: database.url, WEB_ORIGINS: ORIGIN, AUTH_RATE_LIMIT_PER_MINUTE: '10000', ...options.env });
  const db = createDatabase(database.url);
  const fake = new FakePaymentProvider();
  const payments = new PaymentProviderRegistry().register(fake);
  for (const provider of options.providers ?? []) payments.register(provider);
  const email = new FakeEmailProvider();
  const sms = new FakeSmsProvider();
  const push = new FakePushProvider();
  const messaging = new MessagingRegistry().register(email).register(sms).register(push);
  for (const provider of options.messagingProviders ?? []) messaging.register(provider);
  const register = new FakeCommerceProvider();
  const commerce = new CommerceRegistry().register(register);
  for (const provider of options.commerceProviders ?? []) commerce.register(provider);
  const errors: Harness['errors'] = [];
  const log = { info: () => {}, error: (obj: object, msg: string) => void errors.push({ obj, msg }) };
  const messenger = createMessenger({ db, messaging, config, log });
  const app = await buildApp({ config, db, payments, commerce, messaging, messenger });
  await app.ready();
  const jobDeps: JobDeps = { db, payments, messenger, config, log };
  const subscribers = builtInSubscribers({ db, config, messenger, log });
  const handled = new Set<string>();
  const harness: Harness = {
    app,
    db,
    databaseUrl: database.url,
    fake,
    payments,
    email,
    sms,
    push,
    messenger,
    register,
    errors,
    async processEvents(orgId) {
      // Handling an event can emit more, so go round until nothing is new.
      for (;;) {
        const fresh = (await domainEvents({ db }, orgId)).filter((event) => !handled.has(event.id));
        if (!fresh.length) return;
        for (const event of fresh) {
          handled.add(event.id);
          for (const s of subscribers) if (wants(s, event.type)) await s.handle(event);
        }
      }
    },
    // A second ahead, so a message queued a moment ago on the database's clock is due.
    deliverMessages: (orgId, now = new Date(Date.now() + 1000)) => messenger.deliverDue(now, 500, orgId),
    async syncCommerce(orgId, now = new Date(Date.now() + 1000)) {
      await harness.processEvents(orgId);
      while (await syncNext({ db, commerce, log }, now, orgId));
    },
    async runJob(name, now = new Date()) {
      const job = scheduledJobs.find((j) => j.name === name);
      if (!job) throw new Error(`No scheduled job named ${name}`);
      await job.run(jobDeps, now);
    },
    async close() {
      await app.close();
      await db.close();
      await database.drop();
    },
  };
  return harness;
}

/** The status and error code of a call that was turned down. */
export async function refusal(reply: Promise<LightMyRequestResponse>): Promise<[number, string]> {
  const res = await reply;
  return [res.statusCode, res.json().error?.code];
}

/**
 * The API for all the tests of the file that calls this, started before the first and closed after the last.
 * Nothing is in it until then, so read from it inside tests and helpers, not while the file loads.
 */
export function harnessForFile(options: HarnessOptions = {}): Harness {
  const h = {} as Harness;
  beforeAll(async () => {
    Object.assign(h, await startHarness(options));
  });
  afterAll(() => h.close());
  return h;
}

/** A gym's events as a subscriber is handed them, the earliest first: all of them, or those of one type. */
export async function domainEvents(h: Pick<Harness, 'db'>, orgId: string, type?: DomainEvent['type']): Promise<DomainEvent[]> {
  const { rows } = await h.db.pool.query<Pick<DomainEvent, 'id' | 'type' | 'payload'> & { occurred_at: Date }>(
    'select * from outbox_events where org_id = $1 and ($2::text is null or type = $2) order by occurred_at, id',
    [orgId, type ?? null],
  );
  return rows.map((r): DomainEvent => ({ id: r.id, type: r.type, orgId, occurredAt: r.occurred_at.toISOString(), payload: r.payload }));
}

/** How many transactions something takes at one gym, to see that a job leaves alone what it has dealt with. */
export async function transactionsAt(h: Pick<Harness, 'db'>, orgId: string, run: () => Promise<unknown>): Promise<number> {
  const spy = vi.spyOn(h.db, 'withOrg');
  try {
    await run();
    return spy.mock.calls.filter(([id]) => id === orgId).length;
  } finally {
    spy.mockRestore();
  }
}

let counter = 0;
export const unique = () => `${Date.now()}-${process.pid}-${++counter}`;

export interface Actor {
  userId: string;
  orgId: string;
  token: string;
  headers: { authorization: string };
}

export interface Owner extends Actor {
  email: string;
  slug: string;
  /** The session as a browser holds it. */
  cookie: { value: string; httpOnly?: boolean };
}

/** Register a new gym and return its owner. Every test should use its own gym. */
export async function registerOwner(h: Pick<Harness, 'app'>, orgName = 'Iron Works'): Promise<Owner> {
  const email = `owner-${unique()}@example.com`;
  const res = await h.app.inject({
    method: 'POST',
    url: '/v1/auth/register',
    payload: { email, password: 'correct horse battery', name: 'Olive Owner', orgName },
  });
  expect(res.statusCode).toBe(201);
  const body = res.json();
  return {
    email,
    token: body.token,
    userId: body.user.id,
    orgId: body.memberships[0].org.id,
    slug: body.memberships[0].org.slug,
    headers: { authorization: `Bearer ${body.token}` },
    cookie: res.cookies.find((c) => c.name === 'oj_session')!,
  };
}

/** Invite a staff member with one of the default roles ("Admin", "Coach", "Front desk") and accept, which signs them in. */
export async function addStaff(h: Pick<Harness, 'app'>, owner: Actor, roleName: string): Promise<Actor> {
  const roles = (await h.app.inject({ url: `/v1/orgs/${owner.orgId}/roles`, headers: owner.headers })).json();
  const role = roles.find((r: { name: string }) => r.name === roleName);
  if (!role) throw new Error(`No role named ${roleName}`);
  const email = `staff-${unique()}@example.com`;
  const res = await h.app.inject({
    method: 'POST',
    url: `/v1/orgs/${owner.orgId}/invites`,
    headers: owner.headers,
    payload: { email, name: 'Sam Staff', roleId: role.id },
  });
  expect(res.statusCode).toBe(201);
  const inviteToken = new URL(res.json().url).searchParams.get('token');
  const accepted = await h.app.inject({ method: 'POST', url: '/v1/public/invites/accept', payload: { token: inviteToken, password: 'another long password' } });
  expect(accepted.statusCode).toBe(200);
  const { token, user } = accepted.json();
  return { userId: user.id, orgId: owner.orgId, token, headers: { authorization: `Bearer ${token}` } };
}

/**
 * Create a member with a sign-in account directly in the database, and sign
 * them in. Use this when a test needs a member but is not about sign-up.
 */
export async function addMemberWithAccount(
  h: Harness,
  orgId: string,
  status: 'lead' | 'active' | 'inactive' = 'active',
): Promise<Actor & { personId: string; email: string }> {
  const email = `member-${unique()}@example.com`;
  const hash = await hashPassword('member long password');
  const user = await h.db.pool.query('insert into users (email, name, password_hash) values ($1, $2, $3) returning id', [email, 'Mia Member', hash]);
  const userId = user.rows[0].id as string;
  const person = await h.db.pool.query(
    'insert into people (org_id, user_id, first_name, last_name, email, status) values ($1, $2, $3, $4, $5, $6) returning id',
    [orgId, userId, 'Mia', 'Member', email, status],
  );
  const login = await h.app.inject({ method: 'POST', url: '/v1/auth/login', payload: { email, password: 'member long password' } });
  expect(login.statusCode).toBe(200);
  const { token } = login.json<{ token: string }>();
  return { userId, orgId, personId: person.rows[0].id, email, token, headers: { authorization: `Bearer ${token}` } };
}

export type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/** Call the API; the path starts after /v1. */
export const caller = (h: Harness) => async (actor: Actor, method: Method, path: string, payload?: object) => {
  const res = await h.app.inject({ method, url: `/v1${path}`, headers: actor.headers, ...(payload ? { payload } : {}) });
  return { status: res.statusCode, body: res.body ? res.json() : null };
};

/** POST what must then exist, and get it back; the path starts after /v1. */
export const maker = (h: Harness) => async (actor: Actor, path: string, payload: object): Promise<Record<string, any>> => {
  const { status, body } = await caller(h)(actor, 'POST', path, payload);
  expect(status, JSON.stringify(body)).toBe(201);
  return body;
};

export type OrgCaller = (actor: Actor, method: Method, path: string, payload?: object) => Promise<LightMyRequestResponse>;

/** Call the API inside the actor's gym, for the whole reply; the path starts after /v1/orgs/:orgId. */
export const orgCaller =
  (h: Harness): OrgCaller =>
  (actor, method, path, payload) =>
    h.app.inject({ method, url: `/v1/orgs/${actor.orgId}${path}`, headers: actor.headers, ...(payload ? { payload } : {}) });

export async function addLocation(h: Harness, owner: Actor, timezone = 'UTC', name = `Gym ${timezone}`): Promise<string> {
  const res = await h.app.inject({ method: 'POST', url: `/v1/orgs/${owner.orgId}/locations`, headers: owner.headers, payload: { name, timezone } });
  expect(res.statusCode).toBe(201);
  return res.json().id;
}

export interface SubscriptionOptions {
  /** Null means unlimited. */
  credits: number | null;
  status?: 'active' | 'past_due' | 'canceled' | 'expired';
  periodEnd?: Date | null;
}

/** A membership or pack created straight in the database; the billing module is not involved. */
export async function addSubscription(h: Harness, orgId: string, personId: string, opts: SubscriptionOptions): Promise<string> {
  const unlimited = opts.credits === null;
  const plan = await h.db.pool.query(
    `insert into plans (org_id, name, kind, price_amount, currency, interval_unit, interval_count, class_credits)
     values ($1, $2, $3, 1000, 'USD', $4, $5, $6) returning id`,
    [orgId, unlimited ? 'Unlimited' : '10-class pack', unlimited ? 'recurring' : 'pack', unlimited ? 'month' : null, unlimited ? 1 : null, unlimited ? null : 10],
  );
  const sub = await h.db.pool.query(
    `insert into subscriptions (org_id, person_id, plan_id, status, price_amount, currency, credits_remaining, current_period_end)
     values ($1, $2, $3, $4, 1000, 'USD', $5, $6) returning id`,
    [orgId, personId, plan.rows[0].id, opts.status ?? 'active', opts.credits, opts.periodEnd ?? null],
  );
  return sub.rows[0].id;
}

/** A member with an account and an unlimited membership (`credits` null) or a pack with that many credits left. */
export async function addMemberWithCredits(h: Harness, orgId: string, credits: number | null) {
  const member = await addMemberWithAccount(h, orgId);
  return { ...member, subscriptionId: await addSubscription(h, orgId, member.personId, { credits }) };
}

export async function creditsOf(h: Harness, subscriptionId: string): Promise<number | null> {
  const res = await h.db.pool.query('select credits_remaining from subscriptions where id = $1', [subscriptionId]);
  return res.rows[0].credits_remaining;
}

/** What the events of one type said, the earliest first. */
export async function eventsOf(h: Harness, orgId: string, type: string): Promise<Array<Record<string, unknown>>> {
  const { rows } = await h.db.pool.query('select payload from outbox_events where org_id = $1 and type = $2 order by occurred_at, id', [orgId, type]);
  return rows.map((r) => r.payload);
}

/**
 * Run `work` while another transaction holds what `lock` takes, and once it waits for that, let the other go on with `then`
 * and commit. Fails when the two lock things in opposite order: they would wait for each other.
 */
export async function whileLocked<T>(h: Pick<Harness, 'db'>, lock: (c: PoolClient) => Promise<unknown>, work: () => Promise<T>, then: (c: PoolClient) => Promise<unknown>): Promise<T> {
  const c = await h.db.pool.connect();
  try {
    await c.query('begin');
    await lock(c);
    const { rows } = await c.query('select pg_backend_pid() as pid');
    const done = work();
    // Looked at once the other has gone on.
    done.catch(() => {});
    await expect
      .poll(async () => (await h.db.pool.query('select 1 from pg_stat_activity where $1 = any(pg_blocking_pids(pid))', [rows[0].pid])).rowCount, { timeout: 5000 })
      .toBeGreaterThan(0);
    await then(c);
    await c.query('commit');
    return await done;
  } finally {
    await c.query('rollback');
    c.release();
  }
}
