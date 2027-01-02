import type { EmailProvider, MessagingAccountRef, MessagingRegistry, SmsProvider } from '@openjim/provider-kit';
import { eq, sql } from 'drizzle-orm';
import type { Config } from '../../config.js';
import type { Database, Db, Tx } from '../../db/client.js';
import { orgMessagingSettings, orgs } from '../../db/schema.js';
import { orgTimezoneOf } from '../timezone.js';
import type { Channel } from './messenger.js';
import type { Pusher } from './push.js';

type SettingsRow = typeof orgMessagingSettings.$inferSelect;

export interface MessengerDeps {
  db: Database;
  messaging: MessagingRegistry;
  config: Config;
  log: { info(obj: object, msg: string): void; error(obj: object, msg: string): void };
}

/** The same with the notifications that go along with email. */
export interface SendingDeps extends MessengerDeps {
  push: Pusher;
}

export interface OrgContext {
  id: string;
  name: string;
  slug: string;
  timezone: string;
  settings: SettingsRow;
}

const defaultSettings = (orgId: string): SettingsRow => ({
  orgId, emailProvider: null, smsProvider: null, emailFrom: null, senderName: null, replyTo: null, postalAddress: null,
  quietStart: '21:00', quietEnd: '08:00', countryCode: '1', memberMessages: false, emailReplyDomain: null, updatedAt: new Date(),
});

export async function orgContext(tx: Tx | Db, orgId: string): Promise<OrgContext> {
  const [row] = await tx
    .select({ id: orgs.id, name: orgs.name, slug: orgs.slug, timezone: orgTimezoneOf(sql`orgs.id`), settings: orgMessagingSettings })
    .from(orgs)
    .leftJoin(orgMessagingSettings, eq(orgMessagingSettings.orgId, orgs.id))
    .where(eq(orgs.id, orgId));
  if (!row) throw new Error(`No organization ${orgId}`);
  return { ...row, settings: row.settings ?? defaultSettings(orgId) };
}

/** A provider installed on this server, by the channel it sends on. */
export const providerOn = (messaging: MessagingRegistry, channel: Channel, id: string): EmailProvider | SmsProvider | undefined =>
  channel === 'email' ? messaging.email(id) : messaging.sms(id);

export type Sender = { provider: EmailProvider | SmsProvider; account: MessagingAccountRef; from: string; fromName: string; replyTo?: string };

/** Which account a gym's messages go out through; undefined when there is none. */
export function senderFor({ messaging, config }: Pick<MessengerDeps, 'messaging' | 'config'>, channel: Channel, org: OrgContext): Sender | undefined {
  const { settings } = org;
  const system = config.systemSender;
  const own = channel === 'email' ? settings.emailProvider : settings.smsProvider;
  // A gym that may send nothing through the server is as good as without a sender.
  if (!own && system.dailyLimit === 0) return undefined;
  const id = own ?? (channel === 'email' ? system.emailProvider : system.smsProvider);
  const provider = id ? providerOn(messaging, channel, id) : undefined;
  const from = own ? settings.emailFrom : system.emailFrom;
  if (!provider || (channel === 'email' && !from)) return;
  return {
    provider,
    account: { orgId: own ? org.id : null },
    from: from ?? '',
    fromName: settings.senderName ?? org.name,
    ...(settings.replyTo ? { replyTo: settings.replyTo } : {}),
  };
}

/** The domain that answers to a gym's email come in at, if its provider takes email in. */
export function replyDomain(deps: Pick<MessengerDeps, 'messaging' | 'config'>, org: OrgContext): string | undefined {
  const sender = senderFor(deps, 'email', org);
  if (sender?.provider.channel !== 'email' || !sender.provider.capabilities.inbound) return undefined;
  return (sender.account.orgId ? org.settings.emailReplyDomain : deps.config.systemSender.emailReplyDomain) ?? undefined;
}

/** Where a provider reports to: one address for the server's shared account, and one for each gym's own. */
export const webhookUrl = ({ config }: Pick<MessengerDeps, 'config'>, provider: { id: string; channel: Channel }, account: MessagingAccountRef) =>
  `${config.publicApiUrl}/v1/webhooks/${provider.channel}/${provider.id}${account.orgId ? `/${account.orgId}` : ''}`;
