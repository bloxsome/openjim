import type { DomainEvent, EventPayload, EventType } from '@openjim/contracts';
import { and, asc, eq, gt, isNotNull, or, sql } from 'drizzle-orm';
import type { Tx } from '../../db/client.js';
import { checkins, classSessions, documents, invoices, locations, messages, people, reservations, signatures, subscriptions } from '../../db/schema.js';
import type { EventSubscriber, SubscriberDeps } from '../../events/subscribers.js';
import { formatAmount, formatClock, formatDay } from '../../lib/format.js';
import { RECONCILE_AFTER_MS } from '../billing/charging.js';
import { linesOf, type InvoiceRow } from '../billing/invoices.js';
import { isFirstInvoice, type SubscriptionRow } from '../billing/subscriptions.js';
import { toPercentage } from '../billing/tax.js';
import { isChild, stillCounts } from '../families/relations.js';
import { getSession, type SessionView } from '../schedule.service.js';
import { linkToHeldTrial, trialBookedKey } from '../leads/trials.js';
import type { NotificationFacts } from './push.js';
import type { MergeData } from './render.js';
import { orgContext } from './sender.js';

const DOCUMENT_BATCH = 100;

/** What messages to members say about a class. The coaches are the ones it has now, so a substitute is named. */
export async function classData(tx: Tx, session: SessionView): Promise<MergeData> {
  const [location] = await tx.select({ name: locations.name }).from(locations).where(eq(locations.id, session.locationId));
  return {
    class: {
      name: session.name,
      date: formatDay(session.startsAt, session.timezone),
      time: formatClock(session.startsAt, session.timezone),
      location: location!.name,
      coach: session.coaches.length ? `With ${session.coaches.map((c) => c.name).join(' and ')}` : '',
    },
  };
}

type Handlers = { [T in EventType]?: (event: DomainEvent, payload: EventPayload<T>) => Promise<void> };

/** "Includes $13.31 Sales tax (8.875%)", with every tax on the invoice; empty when there is none. */
export async function taxNote(tx: Tx, invoice: InvoiceRow): Promise<string> {
  const totals = new Map<string, number>();
  for (const line of await linesOf(tx, invoice.id)) {
    if (!line.taxAmount) continue;
    const label = `${line.taxName} (${toPercentage(line.taxRatePpm!)}%)`;
    totals.set(label, (totals.get(label) ?? 0) + line.taxAmount);
  }
  if (!totals.size) return '';
  return `Includes ${[...totals].map(([label, amount]) => `${formatAmount(amount, invoice.currency)} ${label}`).join(' and ')}`;
}

async function invoiceData(tx: Tx, invoice: InvoiceRow) {
  const { timezone } = await orgContext(tx, invoice.orgId);
  const fields = {
    description: invoice.description,
    amount: formatAmount(invoice.amount, invoice.currency),
    tax: await taxNote(tx, invoice),
    date: formatDay(invoice.paidAt ?? invoice.createdAt, timezone),
  };
  return { fields, timezone };
}

/** An invoice somebody can be written to about, with what messages say of it. */
async function invoiceToWriteAbout(tx: Tx, id: string) {
  const [invoice] = await tx.select().from(invoices).where(eq(invoices.id, id));
  // A walk-in can ask for a receipt at the till; nobody knows where to send one otherwise.
  if (!invoice?.personId) return;
  return { invoice, ...(await invoiceData(tx, invoice)) };
}

function nextStep(invoice: InvoiceRow, attempt: number, willRetry: boolean, timezone: string): string {
  if (!willRetry && !invoice.subscriptionId) return 'Please get in touch with us to arrange the payment.';
  // Whoever pays for someone else still has their own.
  if (!willRetry) return `We will not try again, and ${invoice.payerId ? 'the' : 'your'} membership has ended. Please get in touch with us if you would like to keep it.`;
  if (invoice.attemptCount > attempt) return 'We have tried again since then and will write to you separately about how that went.';
  if (invoice.nextAttemptAt) return `We will try again on ${formatDay(invoice.nextAttemptAt, timezone)}.`;
  return 'Please get in touch with us to arrange the payment.';
}

/** A purchase refused while the buyer was waiting: they, or the staff selling it, have seen that already. */
const declinedOnTheSpot = (event: DomainEvent, invoice: InvoiceRow, sub: SubscriptionRow) =>
  // A first payment that fails later was a bank debit that bounced, or a charge whose answer had been lost.
  isFirstInvoice(invoice, sub) && Date.parse(event.occurredAt) - Math.min(sub.startedAt.getTime(), sub.createdAt.getTime()) < RECONCILE_AFTER_MS;

/** A class with what messages say about it, while it is still to come. */
async function loadClass(tx: Tx, sessionId: string) {
  const session = await getSession(tx, sessionId);
  if (!session || session.startsAt.getTime() <= Date.now()) return;
  return { session, data: await classData(tx, session) };
}

/** The next batch of active members who have not signed this version of a document, in the order of their ids. */
const yetToSign = (tx: Tx, document: typeof documents.$inferSelect, after: string | undefined) =>
  tx
    .select({ id: people.id })
    .from(people)
    .where(
      and(
        eq(people.status, 'active'),
        // A child has no account; whoever acts for them gets the message.
        or(isNotNull(people.userId), isChild),
        after ? gt(people.id, after) : undefined,
        sql`not exists (
          select 1 from ${signatures}
          where ${signatures.documentId} = ${document.id} and ${signatures.version} = ${document.version} and ${signatures.personId} = ${people.id} and ${stillCounts}
        )`,
      ),
    )
    .orderBy(asc(people.id))
    .limit(DOCUMENT_BATCH);

/**
 * The messages OpenJim sends because something happened. An event can arrive
 * more than once and long after the fact, so every message has a key made from
 * the fact it announces, and each handler checks that its news is still true.
 */
export function systemMessages({ db, config, messenger }: SubscriberDeps): EventSubscriber {
  /** Where members manage bookings, and sign what they must before they book. */
  const memberUrl = `${config.publicWebUrl}/member`;

  /** Queue one message per template; the ones a gym has switched off write nothing. */
  async function send(tx: Tx, orgId: string, to: string | Pick<InvoiceRow, 'personId' | 'payerId'>, templates: string[], fact: string, data: MergeData, push?: NotificationFacts): Promise<void> {
    // What is owed and paid goes to whoever pays.
    const who = typeof to === 'string' ? { personId: to } : { personId: to.payerId ?? to.personId!, aboutPersonId: to.personId! };
    for (const key of templates) await messenger.enqueue(tx, orgId, { template: { key }, ...who, data, key: `${key}:${fact}`, ...(push ? { push } : {}) });
  }

  const announcePlace = (templates: string[]) => (event: DomainEvent, p: EventPayload<'reservation.booked' | 'reservation.promoted'>) =>
    db.withOrg(event.orgId, async (tx) => {
      // First, as people book all day and the confirmation is off until a gym switches it on.
      let on = false;
      for (const key of templates) on ||= await messenger.sends(tx, event.orgId, key);
      if (!on) return;
      const found = await loadClass(tx, p.sessionId);
      if (found?.session.status !== 'scheduled') return;
      const [reservation] = await tx.select({ status: reservations.status }).from(reservations).where(eq(reservations.id, p.reservationId));
      if (reservation?.status !== 'booked') return;
      // Staff can give someone a place by checking them in; that person is already standing there.
      const [present] = await tx
        .select({ id: checkins.id })
        .from(checkins)
        .where(and(eq(checkins.sessionId, p.sessionId), eq(checkins.personId, p.personId)));
      if (present) return;
      // A trial booking has a message of its own, sent with the booking.
      const [trial] = await tx.select({ id: messages.id }).from(messages).where(eq(messages.idempotencyKey, trialBookedKey(p.reservationId)));
      if (trial) return;
      await send(tx, event.orgId, p.personId, templates, p.reservationId, found.data, { id: p.sessionId, until: found.session.startsAt });
    });

  const handlers: Handlers = {
    'invoice.paid': async (event, p) => {
      if (p.amount <= 0) return;
      await db.withOrg(event.orgId, async (tx) => {
        const found = await invoiceToWriteAbout(tx, p.invoiceId);
        if (found) await send(tx, event.orgId, found.invoice, ['billing.receipt'], found.invoice.id, { invoice: found.fields });
      });
    },

    'payment.refunded': (event, p) =>
      db.withOrg(event.orgId, async (tx) => {
        const found = await invoiceToWriteAbout(tx, p.invoiceId);
        if (!found) return;
        // One payment can be refunded in parts, and only the event tells the parts apart.
        await send(tx, event.orgId, found.invoice, ['billing.refund'], event.id, {
          invoice: found.fields,
          refund: { amount: formatAmount(p.amount, p.currency), tax: p.taxAmount ? `Includes ${formatAmount(p.taxAmount, p.currency)} tax` : '' },
        });
      }),

    'invoice.payment_failed': (event, p) =>
      db.withOrg(event.orgId, async (tx) => {
        const [row] = await tx
          .select({ invoice: invoices, sub: subscriptions })
          .from(invoices)
          .leftJoin(subscriptions, eq(subscriptions.id, invoices.subscriptionId))
          .where(eq(invoices.id, p.invoiceId));
        if (!row?.invoice.personId) return;
        const { invoice, sub } = row;
        if (sub && declinedOnTheSpot(event, invoice, sub)) return;
        // Paid or called off since. A failed first payment voids its own invoice, so that one is still news.
        if (invoice.status === 'paid' || (invoice.status === 'void' && !(sub && isFirstInvoice(invoice, sub)))) return;
        const { fields, timezone } = await invoiceData(tx, invoice);
        await send(tx, event.orgId, invoice, ['billing.payment_failed', 'billing.payment_failed_sms'], `${invoice.id}:${p.attempt}`, {
          invoice: { ...fields, nextStep: nextStep(invoice, p.attempt, p.willRetry, timezone) },
          link: { url: `${memberUrl}/membership` },
        });
      }),

    'reservation.booked': announcePlace(['booking.confirmed']),
    'reservation.promoted': announcePlace(['booking.promoted', 'booking.promoted_sms']),

    'class_session.canceled': (event, p) =>
      db.withOrg(event.orgId, async (tx) => {
        const found = await loadClass(tx, p.sessionId);
        if (found?.session.status !== 'canceled') return;
        // Canceling the class has canceled every reservation too. The ones canceled at that
        // same instant had a place or were waiting; anyone who left earlier needs no message.
        const affected = await tx
          .selectDistinctOn([people.id], { person: people, child: isChild })
          .from(reservations)
          .innerJoin(people, eq(people.id, reservations.personId))
          .innerJoin(classSessions, eq(classSessions.id, reservations.sessionId))
          .where(and(eq(reservations.sessionId, p.sessionId), eq(reservations.canceledAt, classSessions.canceledAt)));
        for (const { person, child } of affected) {
          // A lead on a free trial has a link of their own.
          const trialUrl = person.userId || child ? undefined : await linkToHeldTrial(tx, config, person, new Date());
          const fact = `${p.sessionId}:${person.id}`;
          // One key for either email: a lead whose trial has moved on when the event comes again has had theirs.
          await messenger.enqueue(tx, event.orgId, {
            template: { key: trialUrl ? 'lead.trial_canceled' : 'booking.class_canceled' },
            personId: person.id,
            data: { ...found.data, link: { url: trialUrl ?? memberUrl } },
            key: `booking.class_canceled:${fact}`,
            push: { until: found.session.startsAt },
          });
          await send(tx, event.orgId, person.id, ['booking.class_canceled_sms'], fact, { ...found.data, link: { url: memberUrl } }, { until: found.session.startsAt });
        }
      }),

    'document.published': async (event, p) => {
      const key = 'document.to_sign';
      let after: string | undefined;
      do {
        // A transaction per batch: a large gym neither holds one open for minutes nor starts over after a failure.
        after = await db.withOrg(event.orgId, async (tx) => {
          if (!(await messenger.sends(tx, event.orgId, key))) return;
          const [document] = await tx.select().from(documents).where(eq(documents.id, p.documentId));
          // A newer version has its own event.
          if (!document?.required || !document.active || document.version !== p.version) return;
          const batch = await yetToSign(tx, document, after);
          for (const person of batch) {
            await send(tx, event.orgId, person.id, [key], `${document.id}:${document.version}:${person.id}`, {
              document: { title: document.name },
              link: { url: memberUrl },
            }, { id: document.id });
          }
          return batch.length === DOCUMENT_BATCH ? batch.at(-1)!.id : undefined;
        });
      } while (after);
    },
  };

  return {
    name: 'system-messages',
    events: Object.keys(handlers) as EventType[],
    async handle(event) {
      const handler = handlers[event.type] as ((event: DomainEvent, payload: DomainEvent['payload']) => Promise<void>) | undefined;
      await handler?.(event, event.payload);
    },
  };
}
