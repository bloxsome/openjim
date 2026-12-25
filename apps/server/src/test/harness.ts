import {
  CommerceRegistry,
  FakeCommerceProvider,
  FakeEmailProvider,
  FakePaymentProvider,
  FakeSmsProvider,
  MessagingRegistry,
  PaymentProviderRegistry,
  type CommerceProvider,
  type EmailProvider,
  type PaymentProvider,
  type SmsProvider,
} from '@openjim/provider-kit';
import type { DomainEvent } from '@openjim/contracts';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { expect } from 'vitest';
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
  messagingProviders?: Array<EmailProvider | SmsProvider>;
  /** Extra settings, e.g. SECRETS_KEY. */
  env?: Record<string, string>;
  /** Another server of the test, to run this one on its database, e.g. with other settings. Close this one first. */
  sameDatabaseAs?: Harness;
}

/** Start the API against a database of its own. Call in beforeAll, and close() in afterAll. */
export async function startHarness(options: HarnessOptions = {}): Promise<Harness> {
  const database = options.sameDatabaseAs ? { url: options.sameDatabaseAs.databaseUrl, drop: async () => {} } : await createTestDatabase();
  const config = loadConfig({ NODE_ENV: 'test', DATABASE_URL: database.url, WEB_ORIGINS: ORIGIN, AUTH_RATE_LIMIT_PER_MINUTE: '10000', ...options.env });
  const db = createDatabase(database.url);
  const fake = new FakePaymentProvider();
  const payments = new PaymentProviderRegistry().register(fake);
  for (const provider of options.providers ?? []) payments.register(provider);
  const email = new FakeEmailProvider();
  const sms = new FakeSmsProvider();
  const messaging = new MessagingRegistry().register(email).register(sms);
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
    messenger,
    register,
    errors,
    async processEvents(orgId) {
      // Handling an event can emit more, so go round until nothing is new.
      for (;;) {
        const { rows } = await db.pool.query<Pick<DomainEvent, 'id' | 'type' | 'payload'> & { occurred_at: Date }>('select * from outbox_events where org_id = $1 order by occurred_at, id', [orgId]);
        const fresh = rows.filter((r) => !handled.has(r.id));
        if (!fresh.length) return;
        for (const r of fresh) {
          handled.add(r.id);
          const event: DomainEvent = { id: r.id, type: r.type, orgId, occurredAt: r.occurred_at.toISOString(), payload: r.payload };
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

let counter = 0;
export const unique = () => `${Date.now()}-${process.pid}-${++counter}`;

export interface Actor {
  userId: string;
  orgId: string;
  token: string;
  headers: { authorization: string };
}

/** Register a new gym and return its owner. Every test should use its own gym. */
export async function registerOwner(h: Harness, orgName = 'Iron Works'): Promise<Actor & { email: string; slug: string }> {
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
  };
}

/** Invite a staff member with one of the default roles ("Admin", "Coach", "Front desk") and accept, which signs them in. */
export async function addStaff(h: Harness, owner: Actor, roleName: string): Promise<Actor> {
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
