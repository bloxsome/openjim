import { and, eq, gt, lte, sql } from 'drizzle-orm';
import { classSessions, plans, reservations, subscriptions } from '../db/schema.js';
import { formatAmount, formatDay } from '../lib/format.js';
import { loadSubscriptions } from '../modules/billing/subscription-views.js';
import { classData } from '../modules/messaging/system-messages.js';
import { isoInstant, unqueued } from '../modules/messaging/unqueued.js';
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
    const candidates = await db.system
      .select({ id: subscriptions.id, orgId: subscriptions.orgId })
      .from(subscriptions)
      .innerJoin(plans, eq(plans.id, subscriptions.planId))
      .where(and(due, unqueued(messenger, REMINDER, { orgId: subscriptions.orgId, fact: sql`${subscriptions.id} || ':' || ${isoInstant(subscriptions.currentPeriodEnd)}` })));

    for (const { id, orgId } of candidates) {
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
      // Those reminded on an earlier run are due until the class begins.
      .where(and(due, unqueued(messenger, CLASS_REMINDER, { orgId: reservations.orgId, personId: reservations.personId, fact: sql`${reservations.id}` })));
    for (const { id, orgId } of bookings) {
      try {
        await db.withOrg(orgId, async (tx) => {
          const [row] = await tx
            .select({ sessionId: reservations.sessionId, personId: reservations.personId, startsAt: classSessions.startsAt })
            .from(reservations)
            .innerJoin(classSessions, eq(classSessions.id, reservations.sessionId))
            .where(and(eq(reservations.id, id), due));
          if (!row) return;
          const data = await classData(tx, (await getSession(tx, row.sessionId))!);
          await messenger.enqueue(tx, orgId, { template: { key: CLASS_REMINDER }, personId: row.personId, data, key: `${CLASS_REMINDER}:${id}`, push: { id: row.sessionId, until: row.startsAt } });
        });
      } catch (err) {
        log.error({ err, job: 'messages.class-reminders', id }, 'could not queue a class reminder');
      }
    }
  },
};

export const messageJobs: ScheduledJob[] = [renewalReminders, classReminders];
