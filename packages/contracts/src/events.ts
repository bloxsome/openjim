import { z } from 'zod';
import { keysOf } from './keys.js';
import { id } from './primitives.js';

/**
 * Domain event catalogue. Every state change writes one of these to the outbox
 * in the same transaction. Automations, outbound webhooks, reporting and live
 * screens all consume the same stream, so this file is a public contract:
 * add fields, never rename or remove them without a new event version.
 */

export const EVENT_PAYLOADS = {
  'org.created': z.object({ orgId: id, name: z.string(), ownerUserId: id }),
  'org.updated': z.object({ orgId: id, name: z.string() }),
  'location.created': z.object({ locationId: id, name: z.string(), timezone: z.string() }),
  'location.updated': z.object({ locationId: id, name: z.string(), timezone: z.string() }),
  'role.created': z.object({ roleId: id, name: z.string(), permissions: z.array(z.string()) }),
  'role.updated': z.object({ roleId: id, name: z.string(), permissions: z.array(z.string()) }),
  'member.added': z.object({ userId: id, roleId: id }),
  'member.role_changed': z.object({ userId: id, roleId: id }),
  'member.removed': z.object({ userId: id }),

  'person.created': z.object({ personId: id, status: z.string() }),
  'person.updated': z.object({ personId: id, status: z.string() }),
  /** They deleted their account. The profile stays, without anything that says who they were. */
  'person.deleted': z.object({ personId: id }),

  /** `role` is what someone is in the family now: guardian, adult or child. Sent when they join it and when that changes. */
  'family.member_set': z.object({ familyId: id, personId: id, role: z.string() }),
  'family.member_removed': z.object({ familyId: id, personId: id }),
  'family.payer_changed': z.object({ familyId: id, payerId: id.nullable() }),

  'lead.created': z.object({ personId: id, source: z.string().nullable() }),
  /** An enquiry through the public form, from a new lead or someone the gym already knew. */
  'lead.enquired': z.object({ personId: id, activityId: id, known: z.boolean() }),
  'lead.stage_changed': z.object({ personId: id, from: z.string(), to: z.string() }),
  /** A lead became a member. */
  'lead.converted': z.object({ personId: id }),
  'lead_settings.updated': z.object({ orgId: id }),
  /** The one free trial a person gets. Not a membership: `subscription.started` is not sent for it. */
  'trial.started': z.object({ personId: id, subscriptionId: id }),

  'plan.created': z.object({ planId: id, name: z.string(), kind: z.string() }),
  'plan.updated': z.object({ planId: id, name: z.string(), kind: z.string() }),
  'billing_settings.updated': z.object({ orgId: id }),
  'tax_rate.created': z.object({ taxRateId: id, name: z.string(), percentage: z.number(), inclusive: z.boolean() }),
  'tax_rate.updated': z.object({ taxRateId: id, name: z.string(), percentage: z.number(), inclusive: z.boolean(), active: z.boolean() }),

  'subscription.started': z.object({ subscriptionId: id, personId: id, planId: id }),
  'subscription.renewed': z.object({ subscriptionId: id, personId: id, periodEnd: z.string() }),
  'subscription.past_due': z.object({ subscriptionId: id, personId: id, invoiceId: id }),
  'subscription.recovered': z.object({ subscriptionId: id, personId: id }),
  'subscription.cancel_scheduled': z.object({ subscriptionId: id, personId: id, endsAt: z.string() }),
  'subscription.cancel_reverted': z.object({ subscriptionId: id, personId: id }),
  'subscription.ended': z.object({ subscriptionId: id, personId: id, reason: z.string() }),
  /** A hold was agreed, or its end was moved. */
  'subscription.hold_set': z.object({ holdId: id, subscriptionId: id, personId: id }),
  /** A member asks for a hold, and staff decline it. An approved one is `hold_set`. */
  'subscription.hold_requested': z.object({ holdId: id, subscriptionId: id, personId: id }),
  'subscription.hold_declined': z.object({ holdId: id, subscriptionId: id, personId: id }),
  'subscription.hold_started': z.object({ holdId: id, subscriptionId: id, personId: id }),
  'subscription.hold_ended': z.object({ holdId: id, subscriptionId: id, personId: id }),
  /** A member has planned a change for the renewal. */
  'subscription.plan_change_planned': z.object({ subscriptionId: id, personId: id, planSwitchId: id }),
  /** Staff have called off or replaced a change that a member had planned. */
  'subscription.plan_change_called_off': z.object({ subscriptionId: id, personId: id, planSwitchId: id }),
  'subscription.plan_changed': z.object({ subscriptionId: id, personId: id, fromPlanId: id, planId: id, planSwitchId: id }),
  /** A booking or visit took one class credit; creditsRemaining is what is left after it. */
  'subscription.credit_used': z.object({ subscriptionId: id, personId: id, creditsRemaining: z.number().int() }),

  // Tax amounts are missing from events recorded before sales tax existed. personId is null for a walk-in who left no name.
  'invoice.paid': z.object({ invoiceId: id, personId: id.nullable(), amount: z.number().int(), taxAmount: z.number().int().optional(), currency: z.string() }),
  'invoice.payment_failed': z.object({ invoiceId: id, personId: id.nullable(), reason: z.string(), attempt: z.number().int(), willRetry: z.boolean() }),
  'invoice.uncollectible': z.object({ invoiceId: id, personId: id }),
  /** Money arrived for an invoice that had been called off or written off. Nobody owes it, so staff have to refund it or agree what it is for. */
  'payment.unexpected': z.object({ paymentId: id, invoiceId: id, personId: id.nullable(), amount: z.number().int(), currency: z.string() }),
  'payment.refunded': z.object({
    paymentId: id,
    invoiceId: id,
    amount: z.number().int(),
    taxAmount: z.number().int().optional(),
    currency: z.string(),
  }),
  'payment_method.added': z.object({ personId: id, paymentMethodId: id }),

  'product.created': z.object({ productId: id, name: z.string() }),
  'product.updated': z.object({ productId: id, name: z.string(), active: z.boolean() }),
  /** What is on hand of these has changed. `source` is the outside till that did it; null when it was done here. */
  'stock.changed': z.object({ variantIds: z.array(id), source: z.string().nullable() }),
  /** Something was sold over the counter. It is not paid for yet when it waits for a card or for the next renewal; see invoice.paid. */
  'sale.created': z.object({ saleId: id, invoiceId: id, locationId: id, personId: id.nullable(), amount: z.number().int(), currency: z.string() }),
  /** The payment did not go through, so nothing was sold and the stock is back. */
  'sale.voided': z.object({ saleId: id, invoiceId: id }),
  'sale.returned': z.object({ saleId: id, returnId: id, invoiceId: id }),

  'class_type.created': z.object({ classTypeId: id, name: z.string() }),
  'class_type.updated': z.object({ classTypeId: id, name: z.string(), active: z.boolean() }),
  'class_series.created': z.object({ seriesId: id, name: z.string() }),
  'class_session.created': z.object({ sessionId: id, name: z.string(), startsAt: z.string() }),
  'class_session.canceled': z.object({ sessionId: id, name: z.string(), startsAt: z.string() }),

  'coach.updated': z.object({ userId: id, active: z.boolean() }),
  /** One change to who coaches one or more sessions. `seriesId` is set when it was made to a recurring class. */
  'coaching.changed': z.object({
    sessionIds: z.array(id),
    seriesId: id.nullable(),
    added: z.array(id),
    removed: z.array(id),
    byUserId: id.nullable(),
  }),
  'cover.requested': z.object({ coverId: id, sessionId: id, userId: id }),
  'cover.accepted': z.object({ coverId: id, sessionId: id, userId: id, acceptedBy: id }),
  'cover.unanswered': z.object({ coverId: id, sessionId: id, userId: id }),
  'cover.closed': z.object({ coverId: id, sessionId: id, userId: id, status: z.string() }),
  'time_off.requested': z.object({ timeOffId: id, userId: id }),
  'time_off.decided': z.object({ timeOffId: id, userId: id, approved: z.boolean() }),
  'time_off.canceled': z.object({ timeOffId: id, userId: id }),
  'pay_period.closed': z.object({ periodId: id, startsOn: z.string(), endsOn: z.string() }),

  'reservation.booked': z.object({ reservationId: id, sessionId: id, personId: id }),
  'reservation.waitlisted': z.object({ reservationId: id, sessionId: id, personId: id }),
  'reservation.promoted': z.object({ reservationId: id, sessionId: id, personId: id }),
  'reservation.canceled': z.object({ reservationId: id, sessionId: id, personId: id }),

  'appointment_type.created': z.object({ typeId: id, name: z.string() }),
  'appointment_type.updated': z.object({ typeId: id, name: z.string(), active: z.boolean() }),
  /**
   * `bookingId` is one person's place; several people can share an appointment. `seriesId` is set, here and below, when
   * several of a repeating appointment were booked, moved or canceled in one go, which an `appointment_series` event sums up.
   */
  'appointment.booked': z.object({ bookingId: id, appointmentId: id, personId: id, coachUserId: id, startsAt: z.string(), byUserId: id.nullable(), seriesId: id.optional() }),
  /** A booking that was waiting for its payment came to nothing, after the person had stopped waiting for the answer. */
  'appointment.payment_failed': z.object({ bookingId: id, appointmentId: id, personId: id, coachUserId: id, startsAt: z.string() }),
  'appointment.rescheduled': z.object({
    bookingId: id,
    appointmentId: id,
    personId: id,
    coachUserId: id,
    startsAt: z.string(),
    previousCoachUserId: id,
    previousStartsAt: z.string(),
    byUserId: id.nullable(),
    seriesId: id.optional(),
  }),
  'appointment.canceled': z.object({
    bookingId: id,
    appointmentId: id,
    personId: id,
    coachUserId: id,
    startsAt: z.string(),
    late: z.boolean(),
    byUserId: id.nullable(),
    seriesId: id.optional(),
  }),
  'appointment_series.booked': z.object({ seriesId: id, personId: id, bookingIds: z.array(id), byUserId: id.nullable() }),
  'appointment_series.rescheduled': z.object({
    seriesId: id,
    personId: id,
    moved: z.array(z.object({ bookingId: id, coachUserId: id, startsAt: z.string(), previousCoachUserId: id, previousStartsAt: z.string() })),
    byUserId: id.nullable(),
  }),
  'appointment_series.canceled': z.object({ seriesId: id, personId: id, bookingIds: z.array(id), byUserId: id.nullable() }),
  'appointment.completed': z.object({ bookingId: id, appointmentId: id, personId: id, coachUserId: id }),
  'appointment.no_show': z.object({ bookingId: id, appointmentId: id, personId: id, coachUserId: id }),

  'checkin.created': z.object({ checkinId: id, personId: id, sessionId: id.nullable(), appointmentId: id.nullable().optional(), method: z.string() }),
  'checkin_settings.updated': z.object({ orgId: id }),
  'checkin_credential.added': z.object({ credentialId: id, personId: id, kind: z.string() }),
  'checkin_credential.revoked': z.object({ credentialId: id, personId: id, kind: z.string() }),
  'location.gym_code_replaced': z.object({ locationId: id }),
  'kiosk.created': z.object({ kioskId: id, locationId: id, name: z.string() }),
  'kiosk.updated': z.object({ kioskId: id, locationId: id, name: z.string() }),
  'kiosk.paired': z.object({ kioskId: id, locationId: id }),
  'kiosk.revoked': z.object({ kioskId: id, locationId: id }),

  'program.created': z.object({ programId: id, name: z.string() }),
  'program.updated': z.object({ programId: id, name: z.string() }),
  'workout.created': z.object({ workoutId: id, programId: id, date: z.string(), title: z.string() }),
  'workout.updated': z.object({ workoutId: id, programId: id, date: z.string(), title: z.string() }),
  'workout.deleted': z.object({ workoutId: id, programId: id, date: z.string(), title: z.string() }),
  /** Members can see it from now on. Sent once per workout, at its publish time. */
  'workout.published': z.object({ workoutId: id, programId: id, date: z.string(), title: z.string() }),
  'result.logged': z.object({ resultId: id, partId: id, workoutId: id, personId: id, private: z.boolean() }),
  'result.updated': z.object({ resultId: id, partId: id, workoutId: id, personId: id, private: z.boolean() }),
  'result.deleted': z.object({ resultId: id, partId: id, workoutId: id, personId: id, private: z.boolean() }),
  'lift.added': z.object({ liftId: id, movementId: id, personId: id }),
  'lift.deleted': z.object({ liftId: id, movementId: id, personId: id }),
  /**
   * A personal record, for a movement at a number of reps or for a benchmark. `first` means there was
   * nothing to beat; `private` that the result is not for others' eyes.
   */
  'record.set': z.object({
    personId: id,
    resultId: id.nullable(),
    liftId: id.nullable(),
    movementId: id.nullable(),
    benchmarkId: id.nullable(),
    name: z.string(),
    reps: z.number().int().nullable(),
    first: z.boolean(),
    private: z.boolean(),
  }),

  'document.published': z.object({ documentId: id, version: z.number().int() }),
  'document.signed': z.object({ signatureId: id, documentId: id, version: z.number().int(), personId: id }),

  'message.sent': z.object({ messageId: id, personId: id.nullable(), channel: z.string() }),
  'message.delivered': z.object({ messageId: id, personId: id.nullable(), channel: z.string() }),
  'message.failed': z.object({ messageId: id, personId: id.nullable(), channel: z.string(), status: z.string(), detail: z.string().nullable() }),
  'broadcast.created': z.object({ broadcastId: id, name: z.string() }),
  /**
   * Somebody wrote to the gym by text, email or in the app. `from` is their number, address or name. Without a conversation it
   * was only a STOP or START; `needsAnswer` is false for those and for what programs write.
   */
  'message.received': z.object({
    personId: id.nullable(),
    channel: z.string(),
    /** A number or an email address. In the app the id of the person who wrote it, who can be the guardian of `personId`. */
    from: z.string(),
    body: z.string(),
    conversationId: id.nullable(),
    needsAnswer: z.boolean(),
  }),
  /** Staff answered in the inbox. On the channel "app" nothing else tells the person about it. */
  'conversation.answered': z.object({ conversationId: id, entryId: id, personId: id.nullable(), channel: z.string(), byUserId: id }),
} as const;

export type EventType = keyof typeof EVENT_PAYLOADS;
export type EventPayload<T extends EventType> = z.infer<(typeof EVENT_PAYLOADS)[T]>;

export const EVENT_TYPES: EventType[] = keysOf(EVENT_PAYLOADS);

export interface DomainEvent<T extends EventType = EventType> {
  id: string;
  type: T;
  orgId: string;
  occurredAt: string;
  payload: EventPayload<T>;
}

export function parseEventPayload<T extends EventType>(type: T, payload: unknown): EventPayload<T> {
  return EVENT_PAYLOADS[type].parse(payload) as EventPayload<T>;
}
