import type { EventPayload } from '@openjim/contracts';
import { and, count, eq, inArray, like, sql } from 'drizzle-orm';
import type { Tx } from '../../db/client.js';
import { leadSettings, messages, orgMembers, people, personActivities, users } from '../../db/schema.js';
import type { EventSubscriber, SubscriberDeps } from '../../events/subscribers.js';
import type { PersonRow } from './pipeline.js';
import { inviteToTrial, trialState } from './trials.js';

/** Per gym and hour. During a flood of enquiries the lead list says as much as more emails would. */
const MAX_NOTICES_PER_HOUR = 20;

/** Answers an enquiry and tells staff about it, away from the request so that its duration says nothing about who is known. */
export function enquiryMessages(deps: SubscriberDeps): EventSubscriber {
  const { db, config, messenger } = deps;

  /** One reply per address and day: someone else can type in that address as often as they like. */
  async function reply(tx: Tx, person: PersonRow, activityId: string): Promise<void> {
    const [recent] = await tx
      .select({ id: messages.id })
      .from(messages)
      .where(
        and(
          eq(messages.personId, person.id),
          inArray(messages.templateKey, ['lead.enquiry_received', 'lead.trial_invite']),
          sql`${messages.createdAt} > now() - interval '1 day'`,
        ),
      );
    if (recent) return;
    const key = `lead.reply:${activityId}`;
    const now = new Date();
    if (!(await trialState(tx, person, now)).reason) await inviteToTrial(tx, deps, person, { now, key });
    else await messenger.enqueue(tx, person.orgId, { template: { key: 'lead.enquiry_received' }, personId: person.id, key });
  }

  async function notifyStaff(tx: Tx, person: PersonRow, { activityId, known }: EventPayload<'lead.enquired'>): Promise<void> {
    const [settings] = await tx.select({ userIds: leadSettings.notifyUserIds }).from(leadSettings);
    const [activity] = await tx.select().from(personActivities).where(eq(personActivities.id, activityId));
    if (!settings?.userIds.length || !activity) return;
    const [sent] = await tx
      .select({ n: count() })
      .from(messages)
      .where(and(like(messages.idempotencyKey, 'lead.staff_notice:%'), sql`${messages.createdAt} > now() - interval '1 hour'`));
    if (sent!.n >= MAX_NOTICES_PER_HOUR * settings.userIds.length) return;
    // Whoever has left the staff since being chosen is not told.
    const staff = await tx
      .select({ id: users.id, email: users.email, name: users.name })
      .from(orgMembers)
      .innerJoin(users, eq(users.id, orgMembers.userId))
      .where(inArray(orgMembers.userId, settings.userIds));
    const typed = activity.data as { name: string; email: string; phone: string | null };
    for (const { id, email, name } of staff) {
      await messenger.enqueue(tx, person.orgId, {
        template: { key: 'lead.staff_notice' },
        to: { address: email, name },
        data: {
          lead: {
            name: typed.name,
            email: typed.email,
            phone: typed.phone ?? 'not given',
            message: activity.body ?? 'none',
            note: known ? 'You already have a profile for this email address.' : 'This is a new lead.',
          },
          link: { url: `${config.publicWebUrl}/people/${person.id}?tab=activity` },
        },
        key: `lead.staff_notice:${activityId}:${id}`,
      });
    }
  }

  return {
    name: 'enquiry-messages',
    events: ['lead.enquired'],
    async handle(event) {
      const payload = event.payload as EventPayload<'lead.enquired'>;
      await db.withOrg(event.orgId, async (tx) => {
        // Locked so that two enquiries handled at once do not both get a reply.
        const [person] = await tx.select().from(people).where(eq(people.id, payload.personId)).for('update');
        if (!person) return;
        await reply(tx, person, payload.activityId);
        await notifyStaff(tx, person, payload);
      });
    },
  };
}
