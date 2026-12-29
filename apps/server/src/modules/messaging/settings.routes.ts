import { api } from '@openjim/contracts';
import { sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppDeps } from '../../app.js';
import type { Tx } from '../../db/client.js';
import { orgMessagingSettings } from '../../db/schema.js';
import { badRequest, forbidden } from '../../lib/errors.js';
import type { Channel } from './messenger.js';
import { SKIP } from './objections.js';
import { providerOn } from './sender.js';

const OrgParams = z.object({ orgId: z.uuid() });
const ChannelParams = OrgParams.extend({ channel: api.MessageChannel });
const errors = { 400: api.ErrorResponse, 403: api.ErrorResponse, 404: api.ErrorResponse };

async function settingsView({ messenger, config }: Pick<AppDeps, 'messenger' | 'config'>, tx: Tx, orgId: string) {
  const org = await messenger.orgContext(tx, orgId);
  const s = org.settings;
  const status = (channel: Channel) => {
    const own = channel === 'email' ? s.emailProvider : s.smsProvider;
    const sender = messenger.senderFor(channel, org);
    const missing = !sender
      ? SKIP.noProvider
      : sender.account.orgId === null && !config.systemSender.allowsMarketing
        ? SKIP.noMarketing
        : channel === 'email' && !s.postalAddress
          ? SKIP.noPostalAddress
          : null;
    return {
      provider: own,
      ready: sender !== undefined,
      marketingReady: missing === null,
      marketingDetail: missing,
      webhookUrl: own ? messenger.webhookUrl({ id: own, channel }, { orgId }) : null,
    };
  };
  return {
    emailFrom: s.emailFrom, senderName: s.senderName, replyTo: s.replyTo, postalAddress: s.postalAddress,
    quietStart: s.quietStart, quietEnd: s.quietEnd, countryCode: s.countryCode,
    memberMessages: s.memberMessages, emailReplyDomain: s.emailReplyDomain, emailRepliesToInbox: messenger.replyDomain(org) !== undefined,
    email: status('email'), sms: status('sms'),
  };
}

const saveSettings = (tx: Tx, orgId: string, changes: Partial<typeof orgMessagingSettings.$inferInsert>) =>
  tx
    .insert(orgMessagingSettings)
    .values({ orgId, ...changes })
    .onConflictDoUpdate({ target: orgMessagingSettings.orgId, set: { ...changes, updatedAt: sql`now()` } });

export const settingsRoutes =
  (deps: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    const { db, auth, credentials, messaging, messenger } = deps;

    app.get(
      '/orgs/:orgId/messaging',
      { schema: { tags: ['messaging'], summary: 'How this gym sends email and texts', params: OrgParams, response: { 200: api.MessagingSettings, ...errors } } },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'message.read');
        return db.withOrg(ctx.orgId, (tx) => settingsView(deps, tx, ctx.orgId));
      },
    );

    app.patch(
      '/orgs/:orgId/messaging',
      {
        schema: {
          tags: ['messaging'],
          summary: 'Change sender details and quiet hours',
          params: OrgParams,
          body: api.UpdateMessagingSettingsBody,
          response: { 200: api.MessagingSettings, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'message.manage');
        return db.withOrg(ctx.orgId, async (tx) => {
          const { settings } = await messenger.orgContext(tx, ctx.orgId);
          if (settings.emailProvider && req.body.emailFrom === null) throw badRequest('Your own email account needs a "from" address');
          await saveSettings(tx, ctx.orgId, req.body);
          return settingsView(deps, tx, ctx.orgId);
        });
      },
    );

    app.get(
      '/orgs/:orgId/messaging/providers',
      {
        schema: {
          tags: ['messaging'],
          summary: 'Email and SMS providers installed on this server',
          params: OrgParams,
          response: { 200: z.array(api.MessagingProviderInfo), ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'message.manage');
        return Promise.all(
          [...messaging.list('email'), ...messaging.list('sms')].map(async (p) => {
            const fields = [...(p.credentialFields ?? [])];
            return {
              id: p.id,
              displayName: p.displayName,
              channel: p.channel,
              credentialFields: fields,
              connected: fields.length === 0 || (await credentials.has(ctx.orgId, p.id)),
              connectable: fields.length === 0 || credentials.available,
              webhookUrl: messenger.webhookUrl(p, { orgId: ctx.orgId }),
            };
          }),
        );
      },
    );

    app.put(
      '/orgs/:orgId/messaging/providers/:channel',
      {
        schema: {
          tags: ['messaging'],
          summary: 'Choose whose account sends email or texts',
          description: 'Only an owner can change the email account.',
          params: ChannelParams,
          body: api.SetMessagingProviderBody,
          response: { 200: api.MessagingSettings, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'message.manage');
        const { channel } = req.params;
        // Whoever holds the account can read what goes through it, such as links that let staff in.
        if (channel === 'email' && !ctx.isOwner) throw forbidden('Only an owner can change the email account, because links to sign in go through it');
        const adapter = req.body.provider === null ? undefined : providerOn(messaging, channel, req.body.provider);
        if (req.body.provider !== null && !adapter) throw badRequest(`"${req.body.provider}" is not installed on this server`);
        if (adapter) {
          if (channel === 'email') {
            const org = await db.withOrg(ctx.orgId, (tx) => messenger.orgContext(tx, ctx.orgId));
            if (!org.settings.emailFrom) throw badRequest('Set the "from" address first');
          }
          await credentials.connect(ctx.orgId, adapter, req.body.credentials);
        }
        return db.withOrg(ctx.orgId, async (tx) => {
          await saveSettings(tx, ctx.orgId, channel === 'email' ? { emailProvider: adapter?.id ?? null } : { smsProvider: adapter?.id ?? null });
          return settingsView(deps, tx, ctx.orgId);
        });
      },
    );
  };
