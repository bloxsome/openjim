import { and, asc, eq, gt, inArray, isNotNull, lte, not, or, sql, type SQL } from 'drizzle-orm';
import { appointmentBookings, appointments, appointmentTypes } from '../db/schema.js';
import { byGym } from '../lib/gyms.js';
import { payWhenDue } from '../modules/appointments/booking.js';
import { appointmentData } from '../modules/appointments/messages.js';
import { moveMoney, paymentsOf, refund, settleCharge } from '../modules/appointments/payment.js';
import { RECONCILE_AFTER_MS } from '../modules/billing/charging.js';
import { isoInstant, unqueued } from '../modules/messaging/unqueued.js';
import type { ScheduledJob } from './index.js';

/**
 * Finish what a request left open because the provider did not answer or the
 * server stopped: bookings whose charge has since been cleared up, and
 * payments that still have to go back.
 */
const settle: ScheduledJob = {
  name: 'appointments.settle',
  cron: '*/5 * * * *',
  async run(deps, now) {
    const { db, log } = deps;
    const waiting = await db.system
      .select({ id: appointmentBookings.id, orgId: appointmentBookings.orgId })
      .from(appointmentBookings)
      // Younger ones still have someone waiting for the answer.
      .where(and(eq(appointmentBookings.awaitingPayment, true), lte(appointmentBookings.createdAt, new Date(now.getTime() - RECONCILE_AFTER_MS))));
    await byGym(waiting, async ({ id, orgId }) => {
      try {
        await db.withOrg(orgId, (tx) => settleCharge(tx, id, { now, waiting: false }));
      } catch (err) {
        log.error({ err, job: 'appointments.settle', id }, 'could not settle the payment of an appointment');
      }
    });
    const owed = await db.system
      .select({ id: appointmentBookings.id, orgId: appointmentBookings.orgId })
      .from(appointmentBookings)
      .where(eq(appointmentBookings.refundDue, true));
    await byGym(owed, async ({ id, orgId }) => {
      try {
        await refund(deps, orgId, id);
      } catch (err) {
        log.error({ err, job: 'appointments.settle', id }, 'could not return the payment of an appointment');
      }
    });
  },
};

/** What an announcement about a booking is made of: moved to another time, it is announced again. */
const factOf = (bookingId: string, startsAt: Date) => `${bookingId}:${startsAt.toISOString()}`;
const factAbout = { orgId: appointmentBookings.orgId, personId: appointmentBookings.personId, fact: sql`${appointmentBookings.id} || ':' || ${isoInstant(appointments.startsAt)}` };

const WEEK_MS = 7 * 24 * 3_600_000;
const UNCOVERED = 'appointment.uncovered';

/** A condition on `appointment_bookings` and `appointments`: the client has an active membership or pack `s`, of a plan `p` for this type, that is as `what` says. */
const holdsPlan = (what: SQL) => sql`exists (
  select 1 from subscriptions s join plans p on p.id = s.plan_id
  where s.org_id = ${appointmentBookings.orgId} and s.person_id = ${appointmentBookings.personId} and s.status = 'active' and ${appointments.typeId} = any (p.appointment_type_ids) and ${what})`;
/** The period of `s` may end later than it says, as the days on hold are added to it. */
const onHold = sql`exists (select 1 from membership_holds h where h.org_id = s.org_id and h.subscription_id = s.id and h.status in ('scheduled', 'active'))`;

/**
 * Pay for the dates of repeating appointments: those due by charge or invoice, and those that a plan has begun to cover
 * since it renewed or was bought, soonest first, so that credits go to the next dates. A week ahead, whoever has nothing
 * that covers a date is told, once for each time it is moved to.
 */
const pay: ScheduledJob = {
  name: 'appointments.pay',
  cron: '*/15 * * * *',
  async run(deps, now) {
    const { db, config, messenger, log } = deps;
    const due = sql`${appointments.startsAt} <= ${now.toISOString()}::timestamptz + greatest(${appointmentTypes.cancelCutoffMinutes}, 1440) * interval '1 minute'`;
    const soon = new Date(now.getTime() + WEEK_MS);
    // These narrow down whom to look at, on every run until the date has come; the rules themselves are applied to each.
    const mayBeCovered = holdsPlan(sql`coalesce(s.credits_remaining, 1) > 0
      and (coalesce(s.current_period_end > ${appointments.startsAt}, true) or (${appointments.startsAt} <= ${soon.toISOString()} and ${onHold}))`);
    const willBeCovered = holdsPlan(sql`p.kind = 'recurring' and not s.cancel_at_period_end and s.current_period_end <= ${appointments.startsAt} and not ${onHold}`);
    const toTell = and(
      gt(appointments.startsAt, now),
      lte(appointments.startsAt, soon),
      // Whoever booked within the last week has just been told.
      lte(appointmentBookings.createdAt, sql`${appointments.startsAt} - interval '168 hours'`),
      unqueued(messenger, UNCOVERED, factAbout),
      not(willBeCovered),
    );
    const waiting = await db.system
      .select({ id: appointmentBookings.id, orgId: appointmentBookings.orgId })
      .from(appointmentBookings)
      .innerJoin(appointments, eq(appointments.id, appointmentBookings.appointmentId))
      .innerJoin(appointmentTypes, eq(appointmentTypes.id, appointments.typeId))
      .where(
        and(
          eq(appointmentBookings.status, 'booked'),
          isNotNull(appointmentBookings.payWith),
          or(and(inArray(appointmentBookings.payWith, ['method', 'later']), due), and(eq(appointmentBookings.payWith, 'plan'), or(mayBeCovered, toTell))),
        ),
      )
      .orderBy(asc(appointments.startsAt));
    await byGym(waiting, async ({ id, orgId }) => {
      try {
        const after = await db.withOrg(orgId, async (tx) => {
          const { booking, appointment, ...rest } = await payWhenDue(tx, id, now);
          // Whoever booked within the last week has just been told.
          const tell = booking.status === 'booked' && booking.payWith === 'plan' && appointment.startsAt > now && appointment.startsAt <= soon && booking.createdAt <= new Date(appointment.startsAt.getTime() - WEEK_MS);
          const payment = tell ? (await paymentsOf(tx, [booking])).get(id)! : undefined;
          if (payment?.kind === 'uncovered') {
            const { fields, link } = await appointmentData(tx, config, id);
            await messenger.enqueue(tx, orgId, {
              template: { key: UNCOVERED },
              personId: booking.personId,
              data: { appointment: { ...fields, payment: payment.problem }, link },
              key: `${UNCOVERED}:${factOf(id, appointment.startsAt)}`,
              push: { until: appointment.startsAt },
            });
          }
          return rest;
        });
        await moveMoney(deps, orgId, after, now);
      } catch (err) {
        log.error({ err, job: 'appointments.pay', id }, 'could not pay for an appointment of a series');
      }
    });
  },
};

const AHEAD_MS = 24 * 3_600_000;
const REMINDERS = ['appointment.reminder', 'appointment.reminder_sms'];

/** Remind people of an appointment, once for each time it is moved to, the day before. */
const reminders: ScheduledJob = {
  name: 'appointments.reminders',
  cron: '*/15 * * * *',
  async run({ db, config, messenger, log }, now) {
    const due = and(
      eq(appointmentBookings.status, 'booked'),
      eq(appointmentBookings.awaitingPayment, false),
      gt(appointments.startsAt, now),
      lte(appointments.startsAt, new Date(now.getTime() + AHEAD_MS)),
      // Whoever booked within the last day has just had it in front of them.
      lte(appointmentBookings.createdAt, sql`${appointments.startsAt} - interval '1 day'`),
    );
    const upcoming = await db.system
      .select({ id: appointmentBookings.id, orgId: appointmentBookings.orgId })
      .from(appointmentBookings)
      .innerJoin(appointments, eq(appointments.id, appointmentBookings.appointmentId))
      // Those reminded on an earlier run are due until the appointment begins.
      .where(and(due, or(...REMINDERS.map((key) => unqueued(messenger, key, factAbout)))));
    for (const { id, orgId } of upcoming) {
      try {
        await db.withOrg(orgId, async (tx) => {
          const [still] = await tx
            .select({ id: appointmentBookings.id })
            .from(appointmentBookings)
            .innerJoin(appointments, eq(appointments.id, appointmentBookings.appointmentId))
            .where(and(eq(appointmentBookings.id, id), due));
          if (!still) return;
          const { row, fields, link } = await appointmentData(tx, config, id);
          for (const key of REMINDERS) {
            await messenger.enqueue(tx, orgId, {
              template: { key },
              personId: row.booking.personId,
              data: { appointment: fields, link },
              key: `${key}:${factOf(id, row.appointment.startsAt)}`,
              push: { until: row.appointment.startsAt },
            });
          }
        });
      } catch (err) {
        log.error({ err, job: 'appointments.reminders', id }, 'could not queue an appointment reminder');
      }
    }
  },
};

export const appointmentJobs: ScheduledJob[] = [settle, pay, reminders];
