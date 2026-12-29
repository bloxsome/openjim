import { and, desc, eq, isNull, or, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client.js';
import { messageConsents, messageSuppressions } from '../../db/schema.js';
import type { Category, Channel } from './messenger.js';
import { senderFor, type MessengerDeps, type OrgContext } from './sender.js';

type ConsentSource = (typeof messageConsents.$inferInsert)['source'];

/** Why a message was not sent. Shown to staff as they are. */
export const SKIP = {
  noEmail: 'No email address on file',
  noPhone: 'No usable phone number on file',
  noConsent: 'Has not agreed to marketing messages on this channel',
  optedOut: 'Has turned off text messages',
  bounce: 'An earlier message to this address bounced',
  complaint: 'Reported an earlier message as spam',
  stop: 'Replied STOP',
  manual: 'Blocked by staff',
  noProvider: 'No provider is set up for this channel',
  noMarketing: 'Marketing needs the gym to connect its own account for this channel',
  dailyLimit: 'The gym has reached what it may send through this server in 24 hours. Connect its own account to send more',
  shared: 'Shares this address with someone else who gets the message',
  onlyLink: 'Has no account, and the message only links to the member page',
  child: 'A child in a family. Guardians get messages of their own',
  spared: 'Has been told by email and by a notification in the app',
  noPostalAddress: 'Marketing email needs the gym’s postal address in the messaging settings',
} as const;

export const CALLED_OFF = { broadcast: 'The broadcast was canceled', automation: 'The automation was paused', deleted: 'The automation was deleted', account: 'They deleted their account' } as const;

/**
 * Which of these people currently accept a kind of message. Marketing is opt-in; the rest is opt-out, and email about
 * someone's own account always goes.
 */
async function accepting(tx: Tx | Db, orgId: string, personIds: string[], channel: Channel, category: Category): Promise<Set<string>> {
  if (channel === 'email' && category === 'transactional') return new Set(personIds);
  const latest = await tx
    .selectDistinctOn([messageConsents.personId], { personId: messageConsents.personId, granted: messageConsents.granted })
    .from(messageConsents)
    .where(
      and(
        eq(messageConsents.orgId, orgId),
        sql`${messageConsents.personId} = any(${sql.param(personIds)}::uuid[])`,
        eq(messageConsents.channel, channel),
        eq(messageConsents.category, category),
      ),
    )
    .orderBy(messageConsents.personId, desc(messageConsents.id));
  const answers = new Map(latest.map((c) => [c.personId, c.granted]));
  return new Set(personIds.filter((id) => answers.get(id) ?? category === 'transactional'));
}

export const accepts = async (tx: Tx | Db, orgId: string, personId: string, channel: Channel, category: Category): Promise<boolean> =>
  (await accepting(tx, orgId, [personId], channel, category)).has(personId);

export async function setConsent(
  tx: Tx,
  orgId: string,
  personId: string,
  changes: Array<{ channel: Channel; category: Category; granted: boolean }>,
  source: ConsentSource,
  { byUserId = null, messageId = null }: { byUserId?: string | null; messageId?: string | null } = {},
): Promise<void> {
  for (const change of changes) {
    if ((await accepts(tx, orgId, personId, change.channel, change.category)) === change.granted) continue;
    await tx.insert(messageConsents).values({ orgId, personId, ...change, source, byUserId, messageId });
  }
}

export async function preferences(tx: Tx, orgId: string, personId: string) {
  return {
    marketingEmail: await accepts(tx, orgId, personId, 'email', 'marketing'),
    marketingSms: await accepts(tx, orgId, personId, 'sms', 'marketing'),
    serviceSms: await accepts(tx, orgId, personId, 'sms', 'transactional'),
  };
}

type Kind = { channel: Channel; category: Category };

/** For each recipient, why a message of this kind may not be sent to them right now, if it may not. */
export async function objections(
  deps: Pick<MessengerDeps, 'messaging' | 'config'>,
  tx: Tx | Db,
  org: OrgContext,
  { channel, category }: Kind,
  to: Array<{ personId: string | null; recipient: string }>,
): Promise<Array<string | undefined>> {
  const sender = senderFor(deps, channel, org);
  const everyone = !sender
    ? SKIP.noProvider
    : category === 'marketing' && sender.account.orgId === null && !deps.config.systemSender.allowsMarketing
      ? SKIP.noMarketing
      : category === 'marketing' && channel === 'email' && !org.settings.postalAddress
        ? SKIP.noPostalAddress
        : undefined;
  if (!sender || everyone) return to.map(() => everyone);
  const rows = await tx
    .select({ address: messageSuppressions.address, reason: messageSuppressions.reason })
    .from(messageSuppressions)
    .where(
      and(
        // Within a gym's own transaction row security hides the installation-wide rows; the check before sending sees them.
        sender.account.orgId === null
          ? or(eq(messageSuppressions.orgId, org.id), isNull(messageSuppressions.orgId))
          : eq(messageSuppressions.orgId, org.id),
        eq(messageSuppressions.channel, channel),
        sql`${messageSuppressions.address} = any(${sql.param(to.map((t) => t.recipient))}::text[])`,
      ),
    );
  const blocked = new Map(rows.map((r) => [r.address, r.reason]));
  const accepted = await accepting(tx, org.id, to.flatMap((t) => t.personId ?? []), channel, category);
  return to.map(({ personId, recipient }) => {
    if (category === 'marketing' && !personId) return SKIP.noConsent;
    const reason = blocked.get(recipient);
    if (reason) return SKIP[reason];
    if (!personId || accepted.has(personId)) return;
    return category === 'marketing' ? SKIP.noConsent : SKIP.optedOut;
  });
}

/** Why this may not be sent to this address right now, if it may not. Asked when queuing and again just before sending. */
export const objection = async (
  deps: Pick<MessengerDeps, 'messaging' | 'config'>,
  tx: Tx | Db,
  org: OrgContext,
  m: Kind & { personId: string | null; recipient: string },
) => (await objections(deps, tx, org, m, [m]))[0];

/**
 * Which of these addresses are blocked on the installation's shared sender. A gym's own transaction cannot see those blocks,
 * so an audience preview asks separately for what the check before sending would find.
 */
export async function sharedBlocks(deps: MessengerDeps, org: OrgContext, channel: Channel, addresses: string[]): Promise<Map<string, string>> {
  if (!addresses.length || senderFor(deps, channel, org)?.account.orgId !== null) return new Map();
  const rows = await deps.db.system
    .select({ address: messageSuppressions.address, reason: messageSuppressions.reason })
    .from(messageSuppressions)
    .where(
      and(
        isNull(messageSuppressions.orgId),
        eq(messageSuppressions.channel, channel),
        sql`${messageSuppressions.address} = any(${sql.param(addresses)}::text[])`,
      ),
    );
  return new Map(rows.map((r) => [r.address, SKIP[r.reason]]));
}
