import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import swagger from '@fastify/swagger';
import { CommerceRegistry, MessagingRegistry, type PaymentProviderRegistry } from '@openjim/provider-kit';
import Fastify, { type FastifyInstance, type FastifyReply } from 'fastify';
import {
  hasZodFastifySchemaValidationErrors,
  isResponseSerializationError,
  serializerCompiler,
  validatorCompiler,
} from 'fastify-type-provider-zod';
import { z } from 'zod';
import { createAuth, createGuessLimit, PERSON_HEADER, SESSION_COOKIE, type Auth, type GuessLimit } from './auth.js';
import type { Config } from './config.js';
import type { Database } from './db/client.js';
import { documentOptions } from './lib/api-document.js';
import { serializeError, serializeRequest } from './lib/log.js';
import { HttpError, personDeleted, thrownField, tooMany } from './lib/errors.js';
import { isDeletedPersonViolation } from './lib/pg.js';
import { accountDeletionRoutes } from './modules/account-deletion.routes.js';
import { authRoutes } from './modules/auth.routes.js';
import { myAppointmentRoutes } from './modules/appointments/member.routes.js';
import { publicAppointmentRoutes } from './modules/appointments/public.routes.js';
import { appointmentRoutes } from './modules/appointments/staff.routes.js';
import { attendanceRoutes } from './modules/attendance.routes.js';
import { classCoachRoutes } from './modules/coaching/classes.routes.js';
import { coachRoutes } from './modules/coaching/coaches.routes.js';
import { payRoutes } from './modules/coaching/pay.routes.js';
import { createCredentialStore, type CredentialStore } from './modules/credentials.js';
import { invoiceRoutes } from './modules/billing/invoices.routes.js';
import { paymentMethodRoutes } from './modules/billing/payment-methods.routes.js';
import { providerRoutes } from './modules/billing/provider.routes.js';
import { membershipChangeRoutes } from './modules/billing/membership-changes.routes.js';
import { subscriptionRoutes } from './modules/billing/subscriptions.routes.js';
import { webhookRoutes } from './modules/billing/webhooks.routes.js';
import { classTypeRoutes } from './modules/class-types.routes.js';
import { documentRoutes } from './modules/documents.routes.js';
import { commerceLogRoutes, commerceRoutes } from './modules/commerce/routes.js';
import { familyRoutes } from './modules/families/routes.js';
import { inviteRoutes } from './modules/invites.routes.js';
import { orgRoutes } from './modules/org.routes.js';
import { leadRoutes } from './modules/leads/leads.routes.js';
import { publicLeadRoutes } from './modules/leads/public.routes.js';
import { automationRoutes } from './modules/messaging/automations.routes.js';
import { broadcastRoutes } from './modules/messaging/broadcasts.routes.js';
import { checkinRoutes } from './modules/checkin/routes.js';
import { kioskRoutes } from './modules/checkin/kiosk.routes.js';
import { devOutboxRoutes } from './modules/messaging/dev-outbox.js';
import { createMessenger, type Messenger } from './modules/messaging/messenger.js';
import { myInboxRoutes } from './modules/inbox/member.routes.js';
import { inboxRoutes } from './modules/inbox/staff.routes.js';
import { deviceRoutes } from './modules/messaging/devices.routes.js';
import { messagingRoutes } from './modules/messaging/routes.js';
import { peopleRoutes } from './modules/people.routes.js';
import { planRoutes } from './modules/plans.routes.js';
import { productRoutes } from './modules/retail/products.routes.js';
import { saleFollowUpRoutes, salesRoutes } from './modules/retail/sales.routes.js';
import { stockRoutes, stocktakeRoutes } from './modules/retail/stock.routes.js';
import { cardReaderRoutes, tillRoutes } from './modules/retail/till.routes.js';
import { scheduleRoutes } from './modules/schedule.routes.js';
import { taxRateRoutes } from './modules/billing/tax-rates.routes.js';
import { resultRoutes } from './modules/training/results.routes.js';
import { reportRoutes } from './modules/reports/routes.js';
import { workoutRoutes } from './modules/training/workouts.routes.js';

export interface AppDeps {
  config: Config;
  db: Database;
  auth: Auth;
  payments: PaymentProviderRegistry;
  credentials: CredentialStore;
  /** Tills outside OpenJim whose products and stock can be kept alike with its own. */
  commerce: CommerceRegistry;
  messaging: MessagingRegistry;
  messenger: Messenger;
  limitGuesses: GuessLimit;
}

/** Where log lines go instead of the standard output. */
export interface LogTo {
  write(line: string): void;
}

/** Browsers must take the declared type of an answer for its type. */
const NO_GUESSING = { 'x-content-type-options': 'nosniff' };

export async function buildApp(deps: Pick<AppDeps, 'config' | 'db' | 'payments'> & Partial<Pick<AppDeps, 'credentials' | 'commerce' | 'messaging' | 'messenger'>> & { logTo?: LogTo | undefined }): Promise<FastifyInstance> {
  const { config, db } = deps;
  const quiet = { info: () => {}, error: () => {} };
  const messaging = deps.messaging ?? new MessagingRegistry();
  const app = Fastify({
    logger: config.env === 'test' ? false : { level: config.logLevel, serializers: { err: (err: unknown) => serializeError(err), req: serializeRequest }, ...(deps.logTo ? { stream: deps.logTo } : {}) },
    // An address that cannot be decoded is refused before any hook runs.
    frameworkErrors: (err, _req, reply: FastifyReply) => {
      void reply.code(err.statusCode ?? 500).headers(NO_GUESSING).send({ error: { code: 'bad_request', message: err.message } });
    },
    trustProxy: typeof config.trustProxy === 'number' ? (_address, hop) => hop < Number(config.trustProxy) : config.trustProxy,
  });
  app.addHook('onRequest', async (_req, reply) => {
    reply.headers(NO_GUESSING);
  });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  await app.register(cookie);
  await app.register(rateLimit, { global: false });
  const full: AppDeps = {
    ...deps,
    messaging,
    auth: createAuth(db, config),
    commerce: deps.commerce ?? new CommerceRegistry(),
    limitGuesses: createGuessLimit(app, config),
    credentials: deps.credentials ?? createCredentialStore(db, config.secretsKey),
    messenger: deps.messenger ?? createMessenger({ db, messaging, config, log: quiet }),
  };
  await app.register(swagger, {
    openapi: {
      info: {
        title: 'OpenJim API',
        description: 'The API used by the OpenJim web and mobile apps. Third-party integrations use the same endpoints.',
        version: '0.1.0',
      },
      components: {
        securitySchemes: {
          bearer: { type: 'http', scheme: 'bearer' },
          cookie: { type: 'apiKey', in: 'cookie', name: SESSION_COOKIE },
        },
      },
    },
    ...documentOptions,
  });

  app.setErrorHandler((err: unknown, req, reply) => {
    if (err instanceof HttpError) {
      if (err.cause) req.log.error({ err: err.cause }, err.message);
      return reply.code(err.statusCode).send({ error: { code: err.code, message: err.message } });
    }
    // Whatever was being added about them, the answer is the same.
    if (isDeletedPersonViolation(err)) {
      const { statusCode, code, message } = personDeleted();
      return reply.code(statusCode).send({ error: { code, message } });
    }
    if (hasZodFastifySchemaValidationErrors(err)) {
      const message = err.validation
        .map((v) => `${v.instancePath.replace(/^\//, '').replaceAll('/', '.') || 'request'}: ${v.message}`)
        .join('; ');
      return reply.code(400).send({ error: { code: 'validation_failed', message } });
    }
    const status = thrownField(err, 'statusCode');
    if (status === 429) {
      const { code, message } = tooMany();
      return reply.code(429).send({ error: { code, message } });
    }
    if (typeof status === 'number' && status >= 400 && status < 500 && !isResponseSerializationError(err)) {
      return reply.code(status).send({ error: { code: 'bad_request', message: thrownField(err, 'message') } });
    }
    req.log.error({ err }, 'unhandled error');
    return reply.code(500).send({ error: { code: 'internal_error', message: 'Something went wrong' } });
  });

  app.get('/health', { schema: { hide: true } }, async (_req, reply) => {
    try {
      await db.pool.query('select 1');
      return { status: 'ok' };
    } catch {
      return reply.code(503).send({ status: 'database_unavailable' });
    }
  });

  await app.register(
    async (v1) => {
      // So that the API's description says where a guardian names the child. auth.personContext decides whether they may.
      v1.addHook('onRoute', (route) => {
        if (route.url.startsWith('/v1/my/orgs/:orgId')) route.schema = { ...route.schema, headers: z.object({ [PERSON_HEADER]: z.uuid().optional() }) };
      });
      await v1.register(authRoutes(full));
      await v1.register(accountDeletionRoutes(full));
      await v1.register(orgRoutes(full));
      await v1.register(inviteRoutes(full));
      await v1.register(peopleRoutes(full));
      await v1.register(familyRoutes(full));
      await v1.register(leadRoutes(full));
      await v1.register(publicLeadRoutes(full));
      await v1.register(documentRoutes(full));
      await v1.register(taxRateRoutes(full));
      await v1.register(planRoutes(full));
      await v1.register(providerRoutes(full));
      await v1.register(paymentMethodRoutes(full));
      await v1.register(subscriptionRoutes(full));
      await v1.register(membershipChangeRoutes(full));
      await v1.register(invoiceRoutes(full));
      await v1.register(webhookRoutes(full));
      await v1.register(classTypeRoutes(full));
      await v1.register(scheduleRoutes(full));
      await v1.register(attendanceRoutes(full));
      await v1.register(appointmentRoutes(full));
      await v1.register(myAppointmentRoutes(full));
      await v1.register(publicAppointmentRoutes(full));
      await v1.register(checkinRoutes(full));
      await v1.register(kioskRoutes(full));
      await v1.register(workoutRoutes(full));
      await v1.register(resultRoutes(full));
      await v1.register(coachRoutes(full));
      await v1.register(classCoachRoutes(full));
      await v1.register(payRoutes(full));
      await v1.register(productRoutes(full));
      await v1.register(stockRoutes(full));
      await v1.register(stocktakeRoutes(full));
      await v1.register(tillRoutes(full));
      await v1.register(salesRoutes(full));
      await v1.register(saleFollowUpRoutes(full));
      await v1.register(cardReaderRoutes(full));
      await v1.register(commerceRoutes(full));
      await v1.register(commerceLogRoutes(full));
      await v1.register(messagingRoutes(full));
      await v1.register(inboxRoutes(full));
      await v1.register(myInboxRoutes(full));
      await v1.register(deviceRoutes(full));
      await v1.register(broadcastRoutes(full));
      await v1.register(automationRoutes(full));
      await v1.register(reportRoutes(full));
      await v1.register(devOutboxRoutes(full));
      // The web and mobile apps link here, so that where the source is needs saying in one place only.
      v1.get('/source', { schema: { hide: true } }, async (_req, reply) => reply.redirect(full.config.sourceUrl));
      v1.get('/openapi.json', { schema: { hide: true } }, async () => app.swagger());
    },
    { prefix: '/v1' },
  );

  return app;
}
