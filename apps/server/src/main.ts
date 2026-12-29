import { ResendEmailProvider } from '@openjim/email-resend';
import { SquareCommerceProvider, SquarePaymentProvider, type SquareOptions } from '@openjim/payments-square';
import { StripePaymentProvider } from '@openjim/payments-stripe';
import { CommerceRegistry, FakeEmailProvider, FakePaymentProvider, FakePushProvider, FakeSmsProvider, MessagingRegistry, PaymentProviderRegistry } from '@openjim/provider-kit';
import { ExpoPushProvider } from '@openjim/push-expo';
import { TwilioSmsProvider } from '@openjim/sms-twilio';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { createDatabase } from './db/client.js';
import { migrate } from './db/migrate.js';
import { builtInSubscribers } from './events/subscribers.js';
import { scheduledJobs } from './jobs/index.js';
import { syncNext } from './modules/commerce/sync.js';
import { createCredentialStore } from './modules/credentials.js';
import { createMessenger } from './modules/messaging/messenger.js';
import { startWorker, type Worker } from './worker.js';

const config = loadConfig();
const db = createDatabase(config.databaseUrl, { error: (obj, msg) => app.log.error(obj, msg) });

// Payment adapters are registered here. The fake provider is for development
// only and is never offered in production.
const payments = new PaymentProviderRegistry();
if (config.env !== 'production') payments.register(new FakePaymentProvider(undefined, { demo: true, cardAfterMs: 1500 }));

await migrate(config.databaseUrl, (msg) => console.log(`[migrate] ${msg}`));

// Each gym connects its own Stripe or Square account; its keys are read from the
// encrypted credential store when a request for that gym needs them.
const credentials = createCredentialStore(db, config.secretsKey);
payments.register(
  new StripePaymentProvider({
    credentials: async (orgId) => {
      const stored = await credentials.get(orgId, 'stripe');
      return stored?.secretKey && stored.webhookSecret ? { secretKey: stored.secretKey, webhookSecret: stored.webhookSecret } : undefined;
    },
  }),
);
const square: SquareOptions = {
  credentials: async (orgId) => {
    const { applicationId, accessToken, locationId, webhookSignatureKey, currency } = (await credentials.get(orgId, 'square')) ?? {};
    if (!applicationId || !accessToken || !locationId || !webhookSignatureKey) return;
    return { applicationId, accessToken, locationId, webhookSignatureKey, ...(currency ? { currency } : {}) };
  },
};
payments.register(new SquarePaymentProvider(square));
// The registers a gym may sell at besides OpenJim's till, whatever it charges cards with.
const commerce = new CommerceRegistry().register(new SquareCommerceProvider(square));

// Email and SMS work the same way, except that the server administrator can
// also set up a shared sender (organization null), whose keys come from the
// environment.
const messaging = new MessagingRegistry();
if (config.env !== 'production') messaging.register(new FakeEmailProvider()).register(new FakeSmsProvider()).register(new FakePushProvider());
messaging
  .register(
    new ResendEmailProvider({
      credentials: async (orgId) => {
        const stored = orgId ? await credentials.get(orgId, 'resend') : config.systemSender.resend;
        return stored?.apiKey && stored.webhookSecret ? { apiKey: stored.apiKey, webhookSecret: stored.webhookSecret } : undefined;
      },
    }),
  )
  .register(
    new TwilioSmsProvider({
      credentials: async (orgId) => {
        const stored = orgId ? await credentials.get(orgId, 'twilio') : config.systemSender.twilio;
        return stored?.accountSid && stored.authToken && stored.sender
          ? { accountSid: stored.accountSid, authToken: stored.authToken, sender: stored.sender }
          : undefined;
      },
    }),
  )
  .register(new ExpoPushProvider(config.systemSender.expoAccessToken ? { accessToken: config.systemSender.expoAccessToken } : {}));
for (const [name, id, found] of [
  ['SYSTEM_EMAIL_PROVIDER', config.systemSender.emailProvider, messaging.email(config.systemSender.emailProvider ?? '')],
  ['SYSTEM_SMS_PROVIDER', config.systemSender.smsProvider, messaging.sms(config.systemSender.smsProvider ?? '')],
  ['SYSTEM_PUSH_PROVIDER', config.systemSender.pushProvider, messaging.push(config.systemSender.pushProvider ?? '')],
] as const) {
  if (id && !found) throw new Error(`${name}: "${id}" is not a provider this server has`);
}
const messenger = createMessenger({
  db,
  messaging,
  config,
  log: { info: (obj, msg) => app.log.info(obj, msg), error: (obj, msg) => app.log.error(obj, msg) },
});

const app: FastifyInstance = await buildApp({ config, db, payments, credentials, commerce, messaging, messenger });
let worker: Worker | undefined;

if (config.role !== 'api') {
  worker = await startWorker({
    databaseUrl: config.databaseUrl,
    db,
    subscribers: builtInSubscribers({ db, config, messenger, log: app.log }),
    jobs: scheduledJobs,
    jobDeps: { db, payments, messenger, config, log: app.log },
    deliverMessages: () => messenger.deliverDue(),
    checkReceipts: () => messenger.push.checkReceipts(),
    syncCommerce: () => syncNext({ db, commerce, log: app.log }),
    log: app.log,
  });
  app.log.info('worker started');
}

if (config.role !== 'worker') {
  await app.listen({ host: config.host, port: config.port });
}

let stopping = false;
async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  app.log.info({ signal }, 'shutting down');
  await app.close();
  await worker?.stop();
  await db.close();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
