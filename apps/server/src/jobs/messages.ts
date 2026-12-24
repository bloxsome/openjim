import { and, eq, gt, isNull, lte, sql } from 'drizzle-orm';
import { classSessions, messages, messageTemplates, plans, reservations, subscriptions } from '../db/schema.js';
import { formatAmount, formatDay } from '../lib/format.js';
import { loadSubscriptions } from '../modules/billing/subscription-views.js';
import { SYSTEM_TEMPLATES } from '../modules/messaging/catalogue.js';
import { classData } from '../modules/messaging/system-messages.js';
import { getSession } from '../modules/schedule.service.js';
import type { ScheduledJob } from './index.js';

const REMINDER = 'billing.renewal_reminder';
const REMIND_AHEAD_MS = 3 * 86_400_000;

/** Tell members a few days ahead that their membership is about to renew, once per period. */
const renewalReminders: ScheduledJob = {
  name: 'messages.renewal-reminders',
  cron: '40 * * * *',
  async run({ db, messenger, log }, now) {
    const due = and(
      eq(subscriptions.status, 'active'),
      eq(subscriptions.cancelAtPeriodEnd, false),
      gt(subscriptions.currentPeriodEnd, now),
      lte(subscriptions.currentPeriodEnd, new Date(now.getTime() + REMIND_AHEAD_MS)),
      eq(plans.kind, 'recurring'),
    );
    const enabledByDefault = SYSTEM_TEMPLATES.get(REMINDER)!.enabledByDefault;
    const candidates = await db.system
      .select({ id: subscriptions.id, orgId: subscriptions.orgId, enabled: messageTemplates.enabled })
      .from(subscriptions)
      .innerJoin(plans, eq(plans.id, subscriptions.planId))
      .leftJoin(messageTemplates, and(eq(messageTemplates.orgId, subscriptions.orgId), eq(messageTemplates.key, REMINDER)))
      .where(due);

    for (const { id, orgId, enabled } of candidates) {
      if (!(enabled ?? enabledByDefault)) continue;
      try {
        await db.withOrg(orgId, async (tx) => {
          // Read again: it may have been canceled or renewed while the others were handled.
          const [row] = await loadSubscriptions(tx, orgId, and(eq(subscriptions.id, id), due));
          // On hold it renews later, and is found again when that comes near.
          if (!row?.renewal?.amount || row.renewal.at?.getTime() !== row.sub.currentPeriodEnd!.getTime()) return;
          const { sub, view, renewal } = row;
          const { timezone } = await messenger.orgContext(tx, orgId);
          await messenger.enqueue(tx, orgId, {
            template: { key: REMINDER },
            personId: view.paidBy?.personId ?? sub.personId,
            aboutPersonId: sub.personId,
            data: {
              plan: { name: renewal.planName },
              renewal: { amount: formatAmount(renewal.amount, sub.currency), date: formatDay(sub.currentPeriodEnd!, timezone) },
            },
            key: `${REMINDER}:${sub.id}:${sub.currentPeriodEnd!.toISOString()}`,
          });
        });
      } catch (err) {
        log.error({ err, job: 'messages.renewal-reminders', id }, 'could not queue a renewal reminder');
      }
    }
  },
};

const CLASS_REMINDER = 'booking.reminder';
const CLASS_REMINDER_AHEAD_MS = 24 * 3_600_000;

/** Remind people of a class they booked, once, the day before. */
const classReminders: ScheduledJob = {
  name: 'messages.class-reminders',
  cron: '*/15 * * * *',
  async run({ db, messenger, log }, now) {
    const due = and(
      eq(reservations.status, 'booked'),
      eq(classSessions.status, 'scheduled'),
      gt(classSessions.startsAt, now),
      lte(classSessions.startsAt, new Date(now.getTime() + CLASS_REMINDER_AHEAD_MS)),
      // Whoever booked within the last day has just had it in front of them.
      lte(reservations.createdAt, sql`${classSessions.startsAt} - interval '1 day'`),
    );
    const bookings = await db.system
      .select({ id: reservations.id, orgId: reservations.orgId })
      .from(reservations)
      .innerJoin(classSessions, eq(classSessions.id, reservations.sessionId))
      // Off until a gym switches it on.
      .innerJoin(messageTemplates, and(eq(messageTemplates.orgId, reservations.orgId), eq(messageTemplates.key, CLASS_REMINDER), eq(messageTemplates.enabled, true)))
      // Those reminded on an earlier run are due until the class begins.
      .leftJoin(messages, and(eq(messages.orgId, reservations.orgId), eq(messages.idempotencyKey, sql`${`${CLASS_REMINDER}:`} || ${reservations.id}`)))
      .where(and(due, isNull(messages.id)));
    for (const { id, orgId } of bookings) {
      try {
        await db.withOrg(orgId, async (tx) => {
          const [row] = await tx
            .select({ sessionId: reservations.sessionId, personId: reservations.personId })
            .from(reservations)
            .innerJoin(classSessions, eq(classSessions.id, reservations.sessionId))
            .where(and(eq(reservations.id, id), due));
          if (!row) return;
          const data = await classData(tx, (await getSession(tx, row.sessionId))!);
          await messenger.enqueue(tx, orgId, { template: { key: CLASS_REMINDER }, personId: row.personId, data, key: `${CLASS_REMINDER}:${id}` });
        });
      } catch (err) {
        log.error({ err, job: 'messages.class-reminders', id }, 'could not queue a class reminder');
      }
    }
  },
};

export const messageJobs: ScheduledJob[] = [renewalReminders, classReminders];
