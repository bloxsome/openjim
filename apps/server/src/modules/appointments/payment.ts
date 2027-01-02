import type { DeclineReason } from '@openjim/provider-kit';
import { and, asc, eq, inArray, isNotNull, or, sql } from 'drizzle-orm';
import type { Tx } from '../../db/client.js';
import { appointmentBookings, appointments, appointmentSeries, appointmentTypes, invoices, payments, refunds, subscriptions } from '../../db/schema.js';
import { emit } from '../../events/outbox.js';
import { badRequest, HttpError } from '../../lib/errors.js';
import { coverFor, refusals, spendEntitlement } from '../attendance.service.js';
import { collect, DECLINE_MESSAGES, interruptedAttempt, startAttempt, type Attempt } from '../billing/charging.js';
import { createInvoice, findTaxRate, type PaymentRow } from '../billing/invoices.js';
import type { BillingDeps } from '../billing/provider.js';
import { refunderOf, reserveRefund, sendRefund } from '../billing/refunds.js';
import { lockInvoice, recordManualPayment } from '../billing/subscriptions.js';
import { outlooks, releaseCredit, type Visit } from '../eligibility.js';
import { usableMethod } from '../families/relations.js';
import { removeIfEmpty } from './calendar.js';
import type { TypeRow } from './types.js';

export type BookingRow = typeof appointmentBookings.$inferSelect;
export type AppointmentRow = typeof appointments.$inferSelect;

export const visitOf = (a: Pick<AppointmentRow, 'typeId' | 'startsAt' | 'locationId'>): Visit => ({ kind: 'appointment', appointmentTypeId: a.typeId, at: a.startsAt, locationId: a.locationId });

export type PaymentChoice =
  | { type: 'plan' }
  | { type: 'method'; paymentMethodId: string }
  | { type: 'manual'; note?: string | undefined }
  | { type: 'later' }
  | { type: 'free' };

export type PaidBy = Pick<BookingRow, 'subscriptionId' | 'creditHeld' | 'invoiceId' | 'paymentMethodId' | 'awaitingPayment'>;

export const UNPAID: PaidBy = { subscriptionId: null, creditHeld: false, invoiceId: null, paymentMethodId: null, awaitingPayment: false };

/** A place for someone at a time, and how they chose to pay for it. */
export interface Sale {
  personId: string;
  startsAt: Date;
  locationId: string;
  payment?: PaymentChoice | undefined;
  /** The member who is booking; see usableMethod. */
  chosenBy?: string;
}

/** Write down what pays for a booking, in its transaction. A charge is then made with the attempt returned, once that has committed. */
export async function payFor(tx: Tx, type: TypeRow, { personId, payment: choice, chosenBy, startsAt, locationId }: Sale, now: Date): Promise<{ paidBy: PaidBy; attempt?: Attempt }> {
  if (choice?.type === 'free' || (type.priceAmount === 0 && choice?.type !== 'plan')) return { paidBy: UNPAID };
  if (!choice) throw new HttpError(400, 'payment_required', 'Choose how to pay for this appointment');
  if (choice.type === 'plan') {
    const { entitlement, uncovered } = await coverFor(tx, personId, visitOf({ typeId: type.id, startsAt, locationId }));
    if (uncovered) throw refusals.notCovered(uncovered);
    return { paidBy: { ...UNPAID, ...(await spendEntitlement(tx, entitlement)) } };
  }

  await assertPayable(tx, type, personId, choice, chosenBy);
  const invoice = await invoiceFor(tx, type, personId, type.priceAmount!);
  const paidBy = { ...UNPAID, invoiceId: invoice.id };
  if (choice.type === 'manual') await recordManualPayment(tx, invoice, undefined, choice.note, now);
  if (choice.type !== 'method') return { paidBy };
  return { paidBy: { ...paidBy, paymentMethodId: choice.paymentMethodId, awaitingPayment: true }, attempt: await startAttempt(tx, invoice, choice.paymentMethodId, false) };
}

/** Refuse to sell a type that has no price, or to charge a method that is not theirs to use. */
export async function assertPayable(tx: Tx, type: TypeRow, personId: string, choice: PaymentChoice, chosenBy?: string): Promise<void> {
  if (choice.type === 'plan' || choice.type === 'free') return;
  if (type.priceAmount === null) throw badRequest(`${type.name} can only be booked with a membership or pack that covers it`);
  if (choice.type === 'method' && !(await usableMethod(tx, personId, choice.paymentMethodId, chosenBy))) throw badRequest('Unknown payment method');
}

const invoiceFor = async (tx: Tx, type: TypeRow, personId: string, unitAmount: number, billedFor?: string) =>
  (await createInvoice(tx, {
    orgId: type.orgId,
    personId,
    subscriptionId: null,
    description: type.name,
    currency: type.currency,
    periodStart: null,
    periodEnd: null,
    sales: [{ item: { kind: 'appointment' }, description: type.name, quantity: 1, unitAmount, taxRate: await findTaxRate(tx, type.taxRateId) }],
    ...(billedFor ? { billedFor } : {}),
  }))!;

// Repeating appointments ---------------------------------------------------------

const DAY_MINUTES = 1440;

/** How long before one of a series its price is charged: once canceling it costs something, and a day before at the latest, to leave time for a card that fails. */
export const chargeLeadMinutes = (type: Pick<TypeRow, 'cancelCutoffMinutes'>) => Math.max(type.cancelCutoffMinutes, DAY_MINUTES);
export const chargeAt = (type: Pick<TypeRow, 'cancelCutoffMinutes'>, startsAt: Date) => new Date(startsAt.getTime() - chargeLeadMinutes(type) * 60_000);

/** What each of a series costs before tax, as agreed when it was booked. */
export async function agreedPrice(tx: Tx, seriesId: string): Promise<number | null> {
  const [series] = await tx.select({ price: appointmentSeries.priceAmount }).from(appointmentSeries).where(eq(appointmentSeries.id, seriesId));
  return series!.price;
}

/**
 * Pay for a booking of a series that has not been paid for: with a plan if one covers it by now, or once it is time by
 * invoice, which is charged with the attempt returned. `settle` is for when it can wait no longer, because they have
 * come or are not getting it back: the price is then owed even if a plan was meant to pay. The booking must be locked.
 */
export async function payPlanned(
  tx: Tx,
  type: TypeRow,
  appointment: AppointmentRow,
  booking: BookingRow,
  { now, settle }: { now: Date; settle: boolean },
): Promise<{ booking: BookingRow; attempt?: Attempt | undefined }> {
  if (!booking.payWith) return { booking };
  const pay = async (paidBy: Partial<PaidBy>): Promise<BookingRow> => {
    const [paid] = await tx.update(appointmentBookings).set({ ...paidBy, payWith: null }).where(eq(appointmentBookings.id, booking.id)).returning();
    return paid!;
  };
  if (booking.payWith === 'plan') {
    const { entitlement } = await coverFor(tx, booking.personId, visitOf(appointment));
    if (entitlement) return { booking: await pay(await spendEntitlement(tx, entitlement)) };
    if (!settle) return { booking };
  } else if (!settle && now < chargeAt(type, appointment.startsAt)) return { booking };

  const price = await agreedPrice(tx, booking.seriesId!);
  if (!price) return { booking };
  const invoice = await invoiceFor(tx, type, booking.personId, price, `appointment:${booking.id}`);
  // The method may have been removed since, or whoever it belongs to no longer pays for them. The invoice then waits.
  const attempt = booking.payWith === 'method' && booking.paymentMethodId ? await startAttempt(tx, invoice, booking.paymentMethodId, true) : undefined;
  return { booking: await pay({ invoiceId: invoice.id }), attempt };
}

/** Charges of an invoice whose outcome is open: not asked yet, or accepted by the provider and still settling. */
async function pendingPayments(tx: Tx, invoiceId: string) {
  return tx.select().from(payments).where(and(eq(payments.invoiceId, invoiceId), eq(payments.status, 'pending')));
}

/** Call off what is still to be paid. False if money has come in or is on its way, which then has to go back. */
async function voidIfUnpaid(tx: Tx, invoiceId: string): Promise<boolean> {
  const { invoice } = (await lockInvoice(tx, invoiceId))!;
  if (invoice.status === 'void' || invoice.status === 'uncollectible') return true;
  if (invoice.status !== 'open' || (await pendingPayments(tx, invoiceId)).length) return false;
  await tx.update(invoices).set({ status: 'void', nextAttemptAt: null }).where(eq(invoices.id, invoiceId));
  return true;
}

/** Give back what paid for a booking. Money that has been taken follows after the transaction, with `refund`. */
export async function giveBack(tx: Tx, booking: BookingRow): Promise<Pick<BookingRow, 'creditHeld' | 'refundDue'>> {
  if (booking.creditHeld) await releaseCredit(tx, booking.subscriptionId!);
  return { creditHeld: false, refundDue: booking.invoiceId !== null && !(await voidIfUnpaid(tx, booking.invoiceId)) };
}

/**
 * Keep what paid for a booking, by the type's rule for canceling late or not
 * coming. A price not paid yet is still owed, except for a booking made without
 * an account: anyone can type a member's address there, so it leaves no debt.
 */
export async function forfeit(tx: Tx, booking: BookingRow): Promise<Partial<BookingRow>> {
  if (booking.guestToken && booking.invoiceId) await voidIfUnpaid(tx, booking.invoiceId);
  return {};
}

/** They came after all, so a price that was called off when they were marked as not coming is owed again. */
export async function owePriceAgain(tx: Tx, booking: BookingRow): Promise<void> {
  if (!booking.invoiceId || booking.refundDue) return;
  await tx.update(invoices).set({ status: 'open' }).where(and(eq(invoices.id, booking.invoiceId), eq(invoices.status, 'void')));
}

export interface Fee {
  /** To be written on the booking. */
  changes: Partial<BookingRow>;
  attempt?: Attempt;
}

/**
 * Bill a fee for canceling late or not coming, and charge it to the method the
 * booking was paid with, or its membership is. Without one, or if the charge
 * fails, the invoice stays open. For a booking made without an account there is
 * no fee, see `forfeit`.
 */
export async function chargeFee(tx: Tx, type: TypeRow, booking: BookingRow, amount: number, description: string): Promise<Fee> {
  if (!amount || booking.guestToken) return { changes: {} };
  const invoice = (await createInvoice(tx, {
    orgId: type.orgId,
    personId: booking.personId,
    subscriptionId: null,
    description,
    currency: type.currency,
    periodStart: null,
    periodEnd: null,
    sales: [{ item: { kind: 'fee' }, description, quantity: 1, unitAmount: amount, taxRate: null }],
  }))!;
  const [sub] = booking.subscriptionId
    ? await tx.select({ paymentMethodId: subscriptions.paymentMethodId }).from(subscriptions).where(eq(subscriptions.id, booking.subscriptionId))
    : [];
  const paymentMethodId = booking.paymentMethodId ?? sub?.paymentMethodId ?? null;
  return {
    changes: { feeInvoiceId: invoice.id, paymentMethodId },
    ...(paymentMethodId ? { attempt: await startAttempt(tx, invoice, paymentMethodId, true) } : {}),
  };
}

/** The person came after all: what they were charged for not coming is called off, or goes back. */
export async function takeBackFee(tx: Tx, booking: BookingRow): Promise<Pick<BookingRow, 'refundDue'>> {
  return { refundDue: booking.feeInvoiceId !== null && !(await voidIfUnpaid(tx, booking.feeInvoiceId)) };
}

// After the transaction ----------------------------------------------------------

type Settled = { status: 'booked' } | { status: 'unknown' } | { status: 'declined'; reason: DeclineReason };

/**
 * Finish a booking whose charge had no outcome yet: announce it once the money
 * is accepted, or let the time go when it was declined. Safe to repeat.
 */
export async function settleCharge(tx: Tx, bookingId: string, opts: { now: Date; waiting: boolean }): Promise<Settled> {
  const [peek] = await tx.select({ appointmentId: appointmentBookings.appointmentId }).from(appointmentBookings).where(eq(appointmentBookings.id, bookingId));
  const [appointment] = await tx.select().from(appointments).where(eq(appointments.id, peek!.appointmentId)).for('update');
  const [booking] = await tx.select().from(appointmentBookings).where(eq(appointmentBookings.id, bookingId)).for('update');
  const { invoice } = (await lockInvoice(tx, booking!.invoiceId!))!;
  const made = await tx.select().from(payments).where(eq(payments.invoiceId, invoice.id));
  const accepted = invoice.status === 'paid' || made.some((p) => p.status === 'succeeded' || (p.status === 'pending' && p.providerPaymentId !== null));
  const failed = made.find((p) => p.status === 'failed');
  const declined = { status: 'declined' as const, reason: (failed?.failureReason ?? 'unknown') as DeclineReason };
  if (!booking!.awaitingPayment) {
    // Asked again by a client that never got the first answer.
    return booking!.status === 'canceled' && !accepted && failed ? declined : { status: 'booked' };
  }
  if (accepted) {
    await tx.update(appointmentBookings).set({ awaitingPayment: false }).where(eq(appointmentBookings.id, bookingId));
    await emitBooked(tx, appointment!, booking!);
    return { status: 'booked' };
  }
  if (made.some((p) => p.status === 'pending')) return { status: 'unknown' };

  await tx.update(appointmentBookings).set({ status: 'canceled', awaitingPayment: false, canceledAt: opts.now }).where(eq(appointmentBookings.id, bookingId));
  if (invoice.status === 'open') await tx.update(invoices).set({ status: 'void', nextAttemptAt: null }).where(eq(invoices.id, invoice.id));
  await removeIfEmpty(tx, appointment!.id);
  // Whoever is waiting for the answer gets it; anyone else was told that it would be confirmed.
  if (!opts.waiting) {
    await emit(tx, booking!.orgId, 'appointment.payment_failed', { bookingId, appointmentId: appointment!.id, personId: booking!.personId, coachUserId: appointment!.coachUserId, startsAt: appointment!.startsAt.toISOString() });
  }
  return declined;
}

export const emitBooked = (tx: Tx, appointment: AppointmentRow, booking: BookingRow, seriesId?: string) =>
  emit(tx, booking.orgId, 'appointment.booked', {
    bookingId: booking.id,
    appointmentId: appointment.id,
    personId: booking.personId,
    coachUserId: appointment.coachUserId,
    startsAt: appointment.startsAt.toISOString(),
    byUserId: booking.bookedByUserId,
    ...(seriesId ? { seriesId } : {}),
  });

/**
 * Take the payment for a new booking while the person waits. Refuses with the
 * reason when it is declined, and the time is free again. Sent again, the
 * request gets the same answer.
 */
export async function takePayment(deps: BillingDeps, orgId: string, { booking, attempt }: { booking: BookingRow; attempt?: Attempt | undefined }, now: Date): Promise<void> {
  if (!booking.invoiceId || !booking.paymentMethodId) return;
  if (attempt) await collect(deps, attempt, now);
  const settled = await deps.db.withOrg(orgId, (tx) => settleCharge(tx, booking.id, { now, waiting: true }));
  if (settled.status === 'declined') throw new HttpError(402, 'payment_failed', DECLINE_MESSAGES[settled.reason]);
  if (settled.status === 'unknown') {
    throw new HttpError(502, 'payment_unconfirmed', 'The payment provider did not answer. The time is held for you, and we will write as soon as the payment is confirmed or has failed.');
  }
}

/** The charge of a booking that is still waiting for its first outcome, to be asked about again. */
export async function unfinishedAttempt(tx: Tx, booking: BookingRow): Promise<Attempt | undefined> {
  if (!booking.awaitingPayment) return undefined;
  return interruptedAttempt(tx, (await lockInvoice(tx, booking.invoiceId!))!.invoice);
}

const MAX_REFUND_TRIES = 3;

/**
 * The payment that has to go back for a booking now. None while a charge or a
 * refund is still on its way, because either may yet fail. Once nothing is left
 * to return, or the provider keeps refusing, the booking is done with.
 */
async function toReturn(tx: Tx, bookingId: string): Promise<PaymentRow | undefined> {
  const [booking] = await tx.select().from(appointmentBookings).where(and(eq(appointmentBookings.id, bookingId), eq(appointmentBookings.refundDue, true))).for('update');
  if (!booking) return undefined;
  const invoiceId = booking.status === 'completed' ? booking.feeInvoiceId! : booking.invoiceId!;
  await lockInvoice(tx, invoiceId);
  const made = await tx.select().from(payments).where(eq(payments.invoiceId, invoiceId)).orderBy(payments.id).for('update');
  const refunded = made.length ? await tx.select().from(refunds).where(inArray(refunds.paymentId, made.map((p) => p.id))) : [];
  if (refunded.some((r) => r.status === 'pending')) return undefined;
  const rejections = (p: PaymentRow) => refunded.filter((r) => r.paymentId === p.id && r.status === 'failed').length;
  const next = made.find((p) => p.status === 'succeeded' && p.refundedAmount < p.amount && rejections(p) < MAX_REFUND_TRIES);
  if (next || made.some((p) => p.status === 'pending')) return next;
  await voidIfUnpaid(tx, invoiceId);
  await tx.update(appointmentBookings).set({ refundDue: false }).where(eq(appointmentBookings.id, bookingId));
  return undefined;
}

/**
 * Return the money of a booking that was canceled in time, or the fee of
 * someone who came after all. Safe to run twice at once: the refund is reserved
 * while the booking is locked. A refund the provider keeps rejecting is left to
 * staff, on the invoice.
 */
export async function refund(deps: BillingDeps, orgId: string, bookingId: string): Promise<void> {
  const look = () => deps.db.withOrg(orgId, (tx) => toReturn(tx, bookingId));
  const due = await look();
  if (!due) return;
  const refunder = await refunderOf(deps, orgId, due.provider);
  const refundId = await deps.db.withOrg(orgId, async (tx) => {
    const payment = await toReturn(tx, bookingId);
    return payment?.id === due.id ? reserveRefund(tx, payment, refunder, { reason: 'Appointment canceled' }) : undefined;
  });
  if (refundId && refunder.provider) await sendRefund(deps, orgId, refundId, refunder.provider);
  await look();
}

export interface AfterCommit {
  attempts?: Array<Attempt | undefined>;
  refundOf?: string[] | undefined;
}

/** Move the money a change has caused. What fails or is cut off here is picked up by the job. */
export async function moveMoney(deps: BillingDeps, orgId: string, { attempts = [], refundOf = [] }: AfterCommit, now: Date): Promise<void> {
  for (const attempt of attempts) if (attempt) await collect(deps, attempt, now);
  for (const id of refundOf) await refund(deps, orgId, id).catch(() => {});
}

// As shown -------------------------------------------------------------------------

export interface PaymentView {
  kind: 'credit' | 'membership' | 'paid' | 'unpaid' | 'pending' | 'refunded' | 'free' | 'planned' | 'uncovered';
  planName: string | null;
  chargeAt: string | null;
  problem: string | null;
  invoiceId: string | null;
  feeInvoiceId: string | null;
}

/** What is to pay for bookings of a series that nothing has paid for yet. */
async function plannedPayments(tx: Tx, bookings: BookingRow[]): Promise<Map<string, Partial<PaymentView> & Pick<PaymentView, 'kind'>>> {
  const waiting = bookings.filter((b) => b.payWith && (b.status === 'booked' || b.status === 'completed'));
  if (!waiting.length) return new Map();
  const rows = await tx
    .select({ booking: appointmentBookings, appointment: appointments, type: appointmentTypes })
    .from(appointmentBookings)
    .innerJoin(appointments, eq(appointments.id, appointmentBookings.appointmentId))
    .innerJoin(appointmentTypes, eq(appointmentTypes.id, appointments.typeId))
    .where(inArray(appointmentBookings.id, waiting.map((b) => b.id)))
    .orderBy(asc(appointments.startsAt));
  const found = new Map<string, Partial<PaymentView> & Pick<PaymentView, 'kind'>>();
  for (const { booking: b, appointment, type } of rows) {
    if (b.payWith === 'plan') continue;
    found.set(b.id, b.payWith === 'method' && b.paymentMethodId ? { kind: 'planned', chargeAt: chargeAt(type, appointment.startsAt).toISOString() } : { kind: 'unpaid' });
  }
  const byPlan = Map.groupBy(rows.filter((r) => r.booking.payWith === 'plan'), (r) => r.booking.personId);
  if (!byPlan.size) return found;
  const outlookOf = await outlooks(tx, new Map([...byPlan].map(([personId, mine]) => [personId, mine.map((r) => visitOf(r.appointment))])));
  for (const [personId, mine] of byPlan) {
    const ahead = outlookOf.get(personId)!;
    mine.forEach(({ booking }, i) => {
      const o = ahead[i]!;
      if ('problem' in o) found.set(booking.id, { kind: 'uncovered', problem: o.problem });
      else found.set(booking.id, { kind: 'planned', planName: 'renewing' in o ? o.renewing : o.entitlement.planName });
    });
  }
  return found;
}

/** What pays for each of these bookings. */
export async function paymentsOf(tx: Tx, bookings: BookingRow[]): Promise<Map<string, PaymentView>> {
  const ids = bookings.flatMap((b) => b.invoiceId ?? []);
  const found = new Map((ids.length ? await tx.select().from(invoices).where(inArray(invoices.id, ids)) : []).map((i) => [i.id, i]));
  const moved = ids.length
    ? await tx
        .select({ invoiceId: payments.invoiceId, status: payments.status, amount: payments.amount, refunded: payments.refundedAmount })
        .from(payments)
        .where(and(inArray(payments.invoiceId, ids), or(eq(payments.status, 'succeeded'), and(eq(payments.status, 'pending'), isNotNull(payments.providerPaymentId)))))
    : [];
  const paid = Map.groupBy(moved, (p) => p.invoiceId);
  const names = await planNames(tx, bookings.flatMap((b) => b.subscriptionId ?? []));
  const planned = await plannedPayments(tx, bookings);
  return new Map(
    bookings.map((b) => {
      const plan = b.subscriptionId ? names.get(b.subscriptionId)! : undefined;
      const invoice = b.invoiceId ? found.get(b.invoiceId) : undefined;
      const kind = (): PaymentView['kind'] => {
        if (plan) return plan.counted ? 'credit' : 'membership';
        if (!invoice || invoice.status === 'void') return 'free';
        const mine = paid.get(invoice.id) ?? [];
        if (mine.some((p) => p.status === 'succeeded' && p.refunded >= p.amount)) return 'refunded';
        if (invoice.status === 'paid') return 'paid';
        return b.awaitingPayment || mine.length ? 'pending' : 'unpaid';
      };
      return [b.id, { kind: kind(), planName: plan?.name ?? null, chargeAt: null, problem: null, invoiceId: b.invoiceId, feeInvoiceId: b.feeInvoiceId, ...planned.get(b.id) }];
    }),
  );
}

async function planNames(tx: Tx, subscriptionIds: string[]): Promise<Map<string, { name: string; counted: boolean }>> {
  if (!subscriptionIds.length) return new Map();
  const rows = await tx
    .select({ id: subscriptions.id, credits: subscriptions.creditsRemaining, name: sql<string>`(select p.name from plans p where p.id = subscriptions.plan_id)` })
    .from(subscriptions)
    .where(inArray(subscriptions.id, subscriptionIds));
  return new Map(rows.map((r) => [r.id, { name: r.name, counted: r.credits !== null }]));
}
