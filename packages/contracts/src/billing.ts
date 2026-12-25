import { z } from 'zod';
import { HOLD_REASON_KEYS } from './memberships.js';
import { currency, id, minorUnits, NamedRef, providerCredentials } from './primitives.js';
import { CANCEL_REASON_KEYS } from './reports.js';

// Sales tax -----------------------------------------------------------------

/** 8.875 means 8.875%. Up to four decimals, which are kept exactly. */
const percentage = z
  .number()
  .min(0)
  .max(100)
  .refine((p) => Math.abs(p * 10_000 - Math.round(p * 10_000)) < 1e-6, 'Use at most four decimals');

export const TaxRate = z.object({
  id,
  orgId: id,
  name: z.string(),
  percentage: z.number(),
  /** True when listed prices already contain the tax; false when it is added on top. */
  inclusive: z.boolean(),
  active: z.boolean(),
});
export const CreateTaxRateBody = z.object({ name: z.string().trim().min(1).max(60), percentage, inclusive: z.boolean() });
export const UpdateTaxRateBody = CreateTaxRateBody.extend({ active: z.boolean() }).partial();

/** A tax as it applies to something for sale, or as it was applied to something sold. */
const AppliedTax = z.object({ id, name: z.string(), percentage: z.number(), inclusive: z.boolean() });

// Plans ---------------------------------------------------------------------

export const PlanKind = z.enum(['recurring', 'pack', 'drop_in']);
export const IntervalUnit = z.enum(['week', 'month', 'year']);

export const Plan = z.object({
  id,
  orgId: id,
  name: z.string(),
  description: z.string().nullable(),
  kind: PlanKind,
  /** The listed price. It contains the tax when `tax.inclusive`. */
  priceAmount: z.number().int(),
  tax: AppliedTax.nullable(),
  /** The tax in one sale at today's rate, and what the buyer pays, tax included. */
  taxAmount: z.number().int(),
  totalAmount: z.number().int(),
  currency: z.string(),
  /** Recurring plans only. */
  intervalUnit: IntervalUnit.nullable(),
  intervalCount: z.number().int().nullable(),
  /** Class bookings included: per billing period for recurring plans, in total for packs. Null means unlimited. */
  classCredits: z.number().int().nullable(),
  /** Packs and drop-ins: days until unused credits expire. Null means never. */
  expiresAfterDays: z.number().int().nullable(),
  /** The class types this plan covers. Null means every class, including classes without a type. */
  classTypes: z.array(NamedRef).nullable(),
  /** Whether it covers visits outside a class. */
  openGym: z.boolean(),
  /** The appointment types it covers. Each one booked takes a credit, if the plan counts them. */
  appointmentTypes: z.array(NamedRef),
  /** Recurring plans: the listed fee for every billing period on hold. */
  holdFeeAmount: z.number().int(),
  /** Recurring plans: members may change to it themselves, as far as the gym's settings let them change plans. */
  membersMayChoose: z.boolean(),
  active: z.boolean(),
});

/** Null covers every class; an empty list none, for a plan that covers appointments only. */
const classTypeIds = z.array(id).max(100).nullable();
const appointmentTypeIds = z.array(id).max(100);

export const CreatePlanBody = z
  .object({
    name: z.string().min(1).max(120),
    description: z.string().max(2000).optional(),
    kind: PlanKind,
    priceAmount: minorUnits,
    currency: currency.optional(),
    intervalUnit: IntervalUnit.optional(),
    intervalCount: z.number().int().min(1).max(24).optional(),
    classCredits: z.number().int().min(1).max(10_000).nullable().optional(),
    expiresAfterDays: z.number().int().min(1).max(3650).nullable().optional(),
    /** Null (the default) covers every class. */
    classTypeIds: classTypeIds.optional(),
    openGym: z.boolean().default(true),
    appointmentTypeIds: appointmentTypeIds.default([]),
    taxRateId: id.nullable().optional(),
    holdFeeAmount: minorUnits.default(0),
    membersMayChoose: z.boolean().default(false),
  })
  .refine((p) => p.kind !== 'recurring' || p.intervalUnit !== undefined, { message: 'A recurring plan needs intervalUnit', path: ['intervalUnit'] })
  .refine((p) => p.kind === 'recurring' || (p.classCredits ?? null) !== null, {
    message: 'A pack or drop-in needs classCredits',
    path: ['classCredits'],
  });
export const UpdatePlanBody = z.object({
  name: z.string().min(1).max(120).optional(),
  description: z.string().max(2000).nullable().optional(),
  priceAmount: minorUnits.optional(),
  classCredits: z.number().int().min(1).max(10_000).nullable().optional(),
  /** What the plan covers applies to its current members too, from their next booking; bookings already made stay. */
  classTypeIds: classTypeIds.optional(),
  openGym: z.boolean().optional(),
  appointmentTypeIds: appointmentTypeIds.optional(),
  /** Applies to sales and renewals from now on. */
  taxRateId: id.nullable().optional(),
  /** Applies to holds agreed from now on. */
  holdFeeAmount: minorUnits.optional(),
  membersMayChoose: z.boolean().optional(),
  active: z.boolean().optional(),
});

// Subscriptions, invoices, payments -----------------------------------------

export const SubscriptionStatus = z.enum(['active', 'past_due', 'canceled', 'expired']);

export const HoldStatus = z.enum(['requested', 'declined', 'scheduled', 'active', 'ended', 'canceled']);

/** A time in which a membership neither charges nor admits. The paid days it interrupts are added at the end. */
export const Hold = z.object({
  id,
  subscriptionId: id,
  status: HoldStatus,
  startsAt: z.iso.datetime(),
  /** When the membership runs again. Null means until someone ends the hold. */
  endsAt: z.iso.datetime().nullable(),
  /** Null for a member who only pays for this membership. */
  reason: z.enum(HOLD_REASON_KEYS).nullable(),
  note: z.string().nullable(),
  /** Asked for or started by the member, not by staff. */
  byMember: z.boolean(),
  /** The listed fee for every billing period on hold. */
  feeAmount: z.number().int(),
  createdAt: z.iso.datetime(),
});

/** Who made a change of plan. Members are not told which of the staff it was. */
const ChangedBy = z.object({
  /** The member, a guardian or whoever pays, not staff. */
  byMember: z.boolean(),
  byName: z.string().nullable(),
});

export const Subscription = z.object({
  id,
  orgId: id,
  personId: id,
  planId: id,
  planName: z.string(),
  kind: PlanKind,
  status: SubscriptionStatus,
  /** The listed price it was sold at, which renewals keep. */
  priceAmount: z.number().int(),
  /** What the next renewal charges, with tax at today's rate. Null when nothing will renew, or when no hold end says when. */
  renewalAmount: z.number().int().nullable(),
  currency: z.string(),
  /** Later than now for a membership sold ahead of its first day. */
  startedAt: z.iso.datetime(),
  /** Recurring: when the next charge is due, counting a hold with an end. Packs: when unused credits expire. */
  currentPeriodEnd: z.iso.datetime().nullable(),
  cancelAtPeriodEnd: z.boolean(),
  /** Null means unlimited. */
  creditsRemaining: z.number().int().nullable(),
  /** The stored method renewals are charged to. Null when paid outside OpenJim. */
  paymentMethodId: id.nullable(),
  /** Whose membership it is. */
  personName: z.string(),
  /** Who pays, when `paymentMethodId` is somebody else's. */
  paidBy: z.object({ personId: id, name: z.string() }).nullable(),
  endedAt: z.iso.datetime().nullable(),
  /** A hold that was asked for, is to come, or is running. */
  hold: Hold.nullable(),
  /** The plan it changes to when it renews. */
  nextPlan: ChangedBy.extend({ id, name: z.string(), priceAmount: z.number().int() }).nullable(),
  /** The last time its plan changed, and from which one. */
  planChange: ChangedBy.extend({ fromPlanName: z.string(), at: z.iso.datetime() }).nullable(),
  /** What a plan switch still owes the member because a refund was rejected. */
  payBackDue: z.number().int(),
  /** The gym's time zone. Show the dates above in it: a renewal on March 4 is March 4 at the gym. */
  timezone: z.string(),
});

export const PaymentChoice = z.discriminatedUnion('type', [
  /** Money taken outside OpenJim (cash, bank transfer, complimentary). */
  z.object({ type: z.literal('manual'), note: z.string().max(200).optional() }),
  /** Charge a stored payment method through the organization's payment provider. */
  z.object({ type: z.literal('method'), paymentMethodId: id }),
]);

/** Repeat a request whose answer was lost with the same requestId; use a new one for every other purchase. */
export const StartSubscriptionBody = z.object({
  requestId: id,
  planId: id,
  payment: PaymentChoice,
  /** The first day of a recurring membership, today or up to a year ahead. It is paid for at once either way. */
  startsOn: z.iso.date().optional(),
});
export const FirstChargeQuery = z.object({ startsOn: z.iso.date().optional() });
/** What a plan charges when it is sold, and until when. */
export const FirstCharge = z.object({
  startsAt: z.iso.datetime(),
  /** When it next renews. Null for a pack that never expires. */
  periodEnd: z.iso.datetime().nullable(),
  /** What the buyer pays now, tax included. */
  amount: z.number().int(),
  taxAmount: z.number().int(),
  currency: z.string(),
  /** Fewer than `ofDays` when the first period is cut short by the gym's billing day. Null for packs. */
  days: z.number().int().nullable(),
  ofDays: z.number().int().nullable(),
  credits: z.number().int().nullable(),
  /** What each renewal charges at today's tax. Null for packs. */
  renewalAmount: z.number().int().nullable(),
  timezone: z.string(),
});

// Holds

export const HoldPreviewQuery = z.object({
  startsOn: z.iso.date(),
  /** The first day the membership runs again. Leave out to hold it until someone ends the hold; members always choose one. */
  endsOn: z.iso.date().optional(),
});
/** What happens to bookings the membership pays for in this time. Needed when there are any; a kept one is not covered while the hold lasts. */
const heldBookings = z.enum(['cancel', 'keep']);
export const CreateHoldBody = HoldPreviewQuery.extend({
  requestId: id,
  reason: z.enum(HOLD_REASON_KEYS),
  note: z.string().trim().max(500).optional(),
  bookings: heldBookings.optional(),
});
export const StaffCreateHoldBody = CreateHoldBody.extend({ waiveFee: z.boolean().default(false) });
export const ApproveHoldBody = z.object({ bookings: heldBookings.optional(), waiveFee: z.boolean().default(false) });
export const ChangeHoldBody = z.object({
  /** Null holds it until someone ends the hold. */
  endsOn: z.iso.date().nullable(),
  bookings: heldBookings.optional(),
});
const Booked = z.object({ id, kind: z.enum(['class', 'appointment']), name: z.string(), startsAt: z.iso.datetime(), waitlisted: z.boolean(), timezone: z.string() });
export const HoldPreview = z.object({
  /** What the hold charges when it begins and for each further billing period, tax included. */
  feeAmount: z.number().int(),
  currency: z.string(),
  intervalUnit: IntervalUnit,
  intervalCount: z.number().int(),
  /** When the paid time runs out once the days on hold are added. Null without an end date. */
  periodEnd: z.iso.datetime().nullable(),
  /** Bookings this membership pays for, and places on a waitlist, in this time. */
  bookings: z.array(Booked),
  timezone: z.string(),
});
/** A live hold with whose it is, for the gym's list. */
export const HoldEntry = Hold.extend({ reason: z.enum(HOLD_REASON_KEYS), person: z.object({ id, firstName: z.string(), lastName: z.string() }), planName: z.string(), timezone: z.string() });

/** How the gym bills memberships and what members may do about theirs themselves. */
export const BillingSettings = z.object({
  /** Monthly plans sold from now on renew on this day of the month. Null: on the day each was sold. */
  billingDay: z.number().int().min(1).max(28).nullable(),
  memberHolds: z.enum(['off', 'request', 'start']),
  memberHoldMaxDays: z.number().int().min(1).max(365),
  memberHoldsPerYear: z.number().int().min(1).max(12),
  /** Whether members may change to a plan with `membersMayChoose`: not at all, when they renew, or also at once. */
  memberPlanChanges: z.enum(['off', 'renewal', 'now']),
});
export const UpdateBillingSettingsBody = BillingSettings.partial();

// Plan switches

export const PlanSwitchTiming = z.enum(['now', 'renewal']);
export const PlanSwitchQuery = z.object({ planId: id, timing: PlanSwitchTiming });
export const PlanSwitchPreview = z.object({
  timing: PlanSwitchTiming,
  currency: z.string(),
  /** What goes on the invoice. For a switch at the renewal, on that of the renewal. */
  lines: z.array(z.object({ description: z.string(), taxAmount: z.number().int(), amount: z.number().int() })),
  /** To pay, tax included: now, or at the renewal. */
  amount: z.number().int(),
  taxAmount: z.number().int(),
  /** Unused time that is worth more than the new plan costs, returned to how it was paid. */
  payBackAmount: z.number().int(),
  /** Whether part of what is paid back was not paid through a provider, so that staff have to hand it over. */
  payBackByHand: z.boolean(),
  /** When the new plan begins, when it then renews, and what for. */
  startsAt: z.iso.datetime(),
  periodEnd: z.iso.datetime(),
  renewalAmount: z.number().int(),
  /** Class credits left once switched. Null means unlimited. */
  credits: z.number().int().nullable(),
  timezone: z.string(),
});
export const SwitchPlanBody = PlanSwitchQuery.extend({
  requestId: id,
  /** How the difference is paid. Needed when there is one to pay now. */
  payment: PaymentChoice.optional(),
  /** The `amount` and `payBackAmount` of the preview: refused with `amount_changed` when they are no longer right. */
  expectedAmount: z.number().int(),
  expectedPayBackAmount: z.number().int().default(0),
});
export const MemberPlanSwitchPreview = PlanSwitchPreview.extend({
  /** Upcoming bookings the new plan does not pay for. They have to be canceled before the plan can change at once. */
  bookings: z.array(Booked),
});
export const MemberSwitchPlanBody = SwitchPlanBody.omit({ expectedPayBackAmount: true }).extend({
  /** The `credits` of the preview, checked like `expectedAmount`. */
  expectedCredits: z.number().int().nullable(),
});
/** Try a rejected refund again, or record that the money was handed over. */
export const PayBackBody = z.object({ method: z.enum(['refund', 'by_hand']) });

/** Switch which stored payment method a membership is charged to. An overdue invoice is retried on the new method straight away. */
export const ChangePaymentMethodBody = z.object({ paymentMethodId: id });
export const CancelSubscriptionBody = z.object({
  atPeriodEnd: z.boolean().default(true),
  /** Why they are leaving, for the gym's reports. */
  reason: z.enum(CANCEL_REASON_KEYS).optional(),
});

export const InvoiceStatus = z.enum(['open', 'paid', 'void', 'uncollectible']);

export const Invoice = z.object({
  id,
  orgId: id,
  /** Null for a sale to a walk-in who left no name. */
  personId: id.nullable(),
  /** Whom it is for. */
  personName: z.string().nullable(),
  /** Who is asked for the money, when that is somebody else. */
  payer: z.object({ personId: id, name: z.string() }).nullable(),
  subscriptionId: id.nullable(),
  /** Bought on the person's account: charged when their membership next renews. */
  collectOnRenewal: z.boolean(),
  status: InvoiceStatus,
  description: z.string(),
  /** The total to pay, tax included. */
  amount: z.number().int(),
  taxAmount: z.number().int(),
  currency: z.string(),
  /** Money that arrived although the invoice had been called off or written off, and has not been given back. */
  unexpectedAmount: z.number().int(),
  attemptCount: z.number().int(),
  nextAttemptAt: z.iso.datetime().nullable(),
  paidAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
});

export const Payment = z.object({
  id,
  invoiceId: id,
  provider: z.string(),
  status: z.enum(['succeeded', 'pending', 'failed']),
  amount: z.number().int(),
  refundedAmount: z.number().int(),
  /** How much of refundedAmount is tax given back. */
  refundedTaxAmount: z.number().int(),
  currency: z.string(),
  failureReason: z.string().nullable(),
  /** How it was paid at the till, when not with a stored method: cash, a card terminal OpenJim does not talk to, or a connected card reader. */
  tender: z.enum(['cash', 'terminal', 'reader']).nullable(),
  createdAt: z.iso.datetime(),
});

export const InvoiceLine = z.object({
  id,
  kind: z.enum(['plan', 'product', 'appointment', 'fee']),
  /** Set for kind `plan`. */
  planId: id.nullable(),
  /** Set for a product from the catalogue. */
  variantId: id.nullable(),
  description: z.string(),
  quantity: z.number().int(),
  /** As listed at the sale: contains the tax when `tax.inclusive`. */
  unitAmount: z.number().int(),
  /** On a line for part of a billing period: the listed price of a whole one. Lines with a negative amount give credit for unused time. */
  wholeAmount: z.number().int().nullable(),
  /** Taken off quantity × unitAmount before tax. */
  discountAmount: z.number().int(),
  discountReason: z.string().nullable(),
  /** How many of `quantity` have been brought back. */
  returnedQuantity: z.number().int(),
  /** The rate as it was at the sale. */
  tax: AppliedTax.nullable(),
  taxAmount: z.number().int(),
  /** What the line adds to the invoice, tax included. */
  amount: z.number().int(),
});

export const InvoiceDetail = Invoice.extend({
  /** The sale at the till this invoice is for, if it is for one. */
  saleId: id.nullable(),
  lines: z.array(InvoiceLine),
  payments: z.array(Payment),
});

export const PurchaseResult = z.object({ subscription: Subscription, invoice: Invoice });

export const PaymentMethod = z.object({
  id,
  personId: id,
  provider: z.string(),
  kind: z.string(),
  brand: z.string().nullable(),
  last4: z.string().nullable(),
  isDefault: z.boolean(),
});

export const MethodSetupBody = z.object({
  kind: z.enum(['card', 'bank_debit', 'wallet']).default('card'),
  /**
   * Where a provider-hosted form should send the person afterwards: a page of
   * the web app or a link into the mobile app. Needed by providers that host
   * the form (the response then carries `data.url`).
   */
  returnUrl: z.string().max(2000).optional(),
});
export const MethodSetupResponse = z.object({ provider: z.string(), data: z.record(z.string(), z.string()) });
/** What the provider's form left the client with: the id of a method it stored, or a one-time token for the server to store. */
export const AttachMethodBody = z.union([
  z.object({ providerMethodId: z.string().min(1).max(200) }),
  z.object({ token: z.string().min(1).max(2000) }),
]);

export const SetPaymentProviderBody = z.object({
  provider: z.string().min(1).max(40).nullable(),
  /**
   * The organization's own keys at the provider, by field key (see the
   * provider's credentialFields). Write-only. Omit to keep the keys already stored.
   */
  credentials: providerCredentials.optional(),
});

/** What a member's app needs to know to offer the right way of adding a payment method. */
export const MyPaymentOptions = z.object({
  /** Null when the gym takes no payments in the app (pay at the front desk). */
  provider: z.string().nullable(),
  /** True when methods are entered on the provider's own page: call setup with a returnUrl and open `data.url`. */
  hostedSetup: z.boolean(),
  /**
   * The page of the web app where the member can add a card, for apps that cannot show this provider's
   * card fields themselves. Null when there is another way.
   */
  webFormUrl: z.string().nullable(),
  methods: z.array(z.string()),
});

export const PaymentProviderStatus = z.object({
  /** The provider in use, or null for manual payments only. */
  provider: z.string().nullable(),
  /** True when the provider needs no keys, or this organization's keys are stored. */
  connected: z.boolean(),
  /** The address to register at the provider so it can report payment results. Null when the provider is not in use. */
  webhookUrl: z.string().nullable(),
});
/** Repeat a request whose answer was lost with the same requestId; use a new one for every other refund. */
export const RefundBody = z.object({ requestId: id, amount: minorUnits.optional(), reason: z.string().max(200).optional() });
export const MarkPaidBody = z.object({ note: z.string().max(200).optional() });
