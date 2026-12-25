import { z } from 'zod';

export * from './appointments.js';
export * from './families.js';
export * from './leads.js';
export * from './retail.js';
export * from './commerce.js';

import { HOLD_REASON_KEYS } from './memberships.js';
import { CANCEL_REASON_KEYS, METRICS, REPORT_KEYS, REPORT_PERIODS, type MetricKey, type ReportPeriod } from './reports.js';

export * from './workouts.js';

const id = z.uuid();

export const ErrorResponse = z.object({
  error: z.object({ code: z.string(), message: z.string() }),
});

export const User = z.object({ id, email: z.email(), name: z.string() });

export const Org = z.object({
  id,
  name: z.string(),
  /** Used in public links such as the member sign-up page. */
  slug: z.string(),
  /** Payment provider used for card and bank payments, if one is set. */
  paymentProvider: z.string().nullable(),
  defaultCurrency: z.string().length(3),
  createdAt: z.iso.datetime(),
});

export const Location = z.object({
  id,
  orgId: id,
  name: z.string(),
  timezone: z.string(),
  createdAt: z.iso.datetime(),
});

export const Role = z.object({
  id,
  orgId: id,
  name: z.string(),
  isOwner: z.boolean(),
  permissions: z.array(z.string()),
});

export const Membership = z.object({
  org: Org,
  role: Role,
  /** Effective permissions; an owner role holds every permission. */
  permissions: z.array(z.string()),
  /** Whether they have a coach profile, and so classes, hours and time off of their own. */
  coach: z.boolean(),
  /** The zone of the gym's own dates, such as invoices and messages: that of its first location. */
  timezone: z.string(),
});

export const MemberOf = z.object({
  orgId: id,
  orgName: z.string(),
  orgSlug: z.string(),
  personId: id,
  /** The zone of the gym's own dates, as for staff. A class has its own. */
  timezone: z.string(),
});

export const OrgMember = z.object({ user: User, roleId: id });

export const Registration = z.object({ open: z.boolean() });

export const RegisterBody = z.object({
  email: z.email().max(254),
  password: z.string().min(10).max(200),
  name: z.string().min(1).max(120),
  orgName: z.string().min(1).max(120),
  defaultCurrency: z.string().length(3).toUpperCase().default('USD'),
});

export const LoginBody = z.object({
  email: z.email().max(254),
  password: z.string().min(1).max(200),
});

export const SessionResponse = z.object({
  /** Opaque bearer token for mobile and API clients. Web clients use the cookie. */
  token: z.string(),
  user: User,
  memberships: z.array(Membership),
  memberOf: z.array(MemberOf),
});


export const MeResponse = z.object({
  user: User,
  /** Whether they have opened a link sent to their address. */
  /** Null while unconfirmed on a server that has no email sender and so cannot ask for it. */
  emailVerified: z.boolean().nullable(),
  /** Organizations this user helps run. */
  memberships: z.array(Membership),
  /** Gyms this user belongs to as a member. */
  memberOf: z.array(MemberOf),
});

export const UpdateOrgBody = z.object({ name: z.string().min(1).max(120) });

const timezone = z
  .string()
  .max(64)
  .refine((tz) => {
    try {
      new Intl.DateTimeFormat('en', { timeZone: tz });
      return true;
    } catch {
      return false;
    }
  }, 'Unknown IANA time zone');

export const CreateLocationBody = z.object({ name: z.string().min(1).max(120), timezone });
export const UpdateLocationBody = CreateLocationBody.partial();

export const CreateRoleBody = z.object({
  name: z.string().min(1).max(60),
  permissions: z.array(z.string()).max(200),
});
export const UpdateRoleBody = CreateRoleBody.partial();

export const ChangeMemberRoleBody = z.object({ roleId: id });

export const PermissionCatalogue = z.array(z.object({ key: z.string(), description: z.string() }));

export const PaymentProviderInfo = z.object({
  id: z.string(),
  displayName: z.string(),
  /** What this organization must enter to connect its own account. Empty when nothing is needed. */
  credentialFields: z.array(z.object({ key: z.string(), label: z.string(), help: z.string().optional(), secret: z.boolean() })),
  /** Whether this organization's keys for the provider are stored. Always true when none are needed. */
  connected: z.boolean(),
  /** False when the server has no SECRETS_KEY, so keys cannot be stored and this provider cannot be connected. */
  connectable: z.boolean(),
  /**
   * The address to register at the provider so it can report payment results. Known before connecting, because
   * some providers only hand out the signing key once it is registered. Null when the provider needs no keys.
   */
  webhookUrl: z.string().nullable(),
  capabilities: z.object({
    methods: z.array(z.string()),
    offSessionCharges: z.boolean(),
    inPerson: z.array(z.string()),
    surcharge: z.boolean(),
    partialRefunds: z.boolean(),
    /** Whether a payment page can also store the method it was paid with. */
    savesMethodAtCheckout: z.boolean(),
    disputes: z.boolean(),
    payoutReporting: z.boolean(),
    currencies: z.array(z.string()),
    /** True when the connected account is for trying things out and moves no real money. */
    testMode: z.boolean(),
  }),
});

// ---------------------------------------------------------------------------
// Phase 1: people, plans, billing, scheduling, attendance, documents
// ---------------------------------------------------------------------------

const isoDateTime = z.iso.datetime({ offset: true });
const isoDate = z.iso.date();
const currency = z.string().length(3).toUpperCase();
/** Integer amount in the currency's minor unit (cents for USD). */
const minorUnits = z.number().int().min(0).max(100_000_000);

export const PublicOrg = z.object({ id, name: z.string(), slug: z.string() });

export const JoinBody = z.object({
  email: z.email().max(254),
  password: z.string().min(10).max(200),
  firstName: z.string().min(1).max(80),
  lastName: z.string().min(1).max(80),
  /** Needed only to claim a profile that staff already created for this email. */
  inviteCode: z.string().max(200).optional(),
  /** Ticked "send me news and offers" on the sign-up form. */
  marketingOptIn: z.boolean().optional(),
});

/** What happened to the invite email: on its way, or not sent and why. */
export const InviteEmail = z.object({ sent: z.boolean(), detail: z.string().nullable() });

export const PersonInvite = z.object({
  /** Shown once. Give it to the member; with it they can sign up and take over this profile. */
  code: z.string(),
  expiresAt: z.iso.datetime(),
  /** A link with the code in it, to pass on by hand when no email went out. */
  url: z.string(),
  emailed: InviteEmail,
});

// People --------------------------------------------------------------------

export const PersonStatus = z.enum(['lead', 'active', 'inactive']);

export const Person = z.object({
  id,
  orgId: id,
  firstName: z.string(),
  lastName: z.string(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  status: PersonStatus,
  notes: z.string().nullable(),
  /** True when this profile is linked to a sign-in account. */
  hasAccount: z.boolean(),
  createdAt: z.iso.datetime(),
});

export const CreatePersonBody = z.object({
  firstName: z.string().min(1).max(80),
  lastName: z.string().min(1).max(80),
  email: z.email().max(254).optional(),
  phone: z.string().max(40).optional(),
  status: PersonStatus.default('lead'),
  notes: z.string().max(5000).optional(),
  /** Where a lead came from, e.g. "Walk-in". */
  leadSource: z.string().trim().min(1).max(60).optional(),
});
// `status` is redeclared without its default so that an update which omits it leaves it unchanged.
export const UpdatePersonBody = CreatePersonBody.partial().extend({ status: PersonStatus.optional() });
export const ListPeopleQuery = z.object({
  q: z.string().max(100).optional(),
  status: PersonStatus.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

// Class types ----------------------------------------------------------------

/** A kind of class ("Yoga", "Kids") that plans can be limited to. */
export const ClassType = z.object({
  id,
  orgId: id,
  name: z.string(),
  /** An inactive type stays on the classes and plans that have it but can no longer be chosen. */
  active: z.boolean(),
});
export const CreateClassTypeBody = z.object({ name: z.string().trim().min(1).max(60) });
export const UpdateClassTypeBody = z.object({ name: z.string().trim().min(1).max(60).optional(), active: z.boolean().optional() });

const NamedRef = z.object({ id, name: z.string() });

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
  credentials: z.record(z.string().max(60), z.string().min(1).max(500)).optional(),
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

// Scheduling ----------------------------------------------------------------

const localTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use 24-hour HH:MM');

export const CoachRole = z.enum(['lead', 'assistant']);

/** Who coaches a class, as members see them. */
export const ClassCoach = z.object({ userId: id, name: z.string(), photoUrl: z.string().nullable(), role: CoachRole });

export const ClassSeries = z.object({
  id,
  orgId: id,
  locationId: id,
  classType: NamedRef.nullable(),
  name: z.string(),
  description: z.string().nullable(),
  /** The lead coach. */
  coachUserId: id.nullable(),
  /** The lead first, then assistants. */
  coaches: z.array(ClassCoach),
  /** 0 = Sunday ... 6 = Saturday, in the location's time zone. */
  weekdays: z.array(z.number().int().min(0).max(6)),
  startTime: z.string(),
  durationMinutes: z.number().int(),
  capacity: z.number().int(),
  startsOn: z.string(),
  endsOn: z.string().nullable(),
  active: z.boolean(),
  /** The program whose workout this class does. */
  programId: id.nullable(),
});

export const CreateClassSeriesBody = z.object({
  locationId: id,
  classTypeId: id.optional(),
  name: z.string().min(1).max(120),
  description: z.string().max(2000).optional(),
  coachUserId: id.optional(),
  assistantUserIds: z.array(id).max(10).optional(),
  weekdays: z.array(z.number().int().min(0).max(6)).min(1).max(7),
  startTime: localTime,
  durationMinutes: z.number().int().min(5).max(600),
  capacity: z.number().int().min(1).max(1000),
  startsOn: isoDate,
  endsOn: isoDate.optional(),
  programId: id.optional(),
});
export const UpdateClassSeriesBody = z.object({
  name: z.string().min(1).max(120).optional(),
  classTypeId: id.nullable().optional(),
  capacity: z.number().int().min(1).max(1000).optional(),
  coachUserId: id.nullable().optional(),
  assistantUserIds: z.array(id).max(10).optional(),
  endsOn: isoDate.nullable().optional(),
  active: z.boolean().optional(),
  programId: id.nullable().optional(),
});

export const ClassSession = z.object({
  id,
  orgId: id,
  locationId: id,
  /** The zone of its location, in which its date and time are shown to everybody. */
  timezone: z.string(),
  seriesId: id.nullable(),
  classType: NamedRef.nullable(),
  name: z.string(),
  /** The lead coach. Null = nobody yet. */
  coachUserId: id.nullable(),
  /** The lead first, then assistants. */
  coaches: z.array(ClassCoach),
  startsAt: z.iso.datetime(),
  endsAt: z.iso.datetime(),
  capacity: z.number().int(),
  status: z.enum(['scheduled', 'canceled']),
  bookedCount: z.number().int(),
  waitlistCount: z.number().int(),
});

export const CreateClassSessionBody = z.object({
  locationId: id,
  classTypeId: id.optional(),
  name: z.string().min(1).max(120),
  coachUserId: id.optional(),
  assistantUserIds: z.array(id).max(10).optional(),
  startsAt: isoDateTime,
  durationMinutes: z.number().int().min(5).max(600),
  capacity: z.number().int().min(1).max(1000),
});
/** Something that speaks against a coach taking a class. A manager may assign them anyway. */
export const CoachIssue = z.object({
  kind: z.enum(['inactive', 'not_qualified', 'lapsed', 'on_leave', 'double_booked', 'unavailable']),
  /** For people, e.g. "On leave Dec 24 to Dec 26". */
  message: z.string(),
});

/** A class as staff see it. */
export const StaffClassSession = ClassSession.extend({
  /** Whether its coaches were changed for this one session, so that changes to the recurring class leave them alone. */
  ownCoaches: z.boolean(),
  /** Problems with its coaches as things are now. Empty once the class is over. */
  coachIssues: z.array(CoachIssue.extend({ userId: id })),
  /** The open request for cover, if there is one. */
  cover: z.object({ id, userId: id, respondBy: z.iso.datetime(), escalated: z.boolean() }).nullable(),
});

/** Whether a member's memberships and packs admit them to a class, and if not, why and what would. */
export const ClassAccess = z.object({
  covered: z.boolean(),
  /** The membership or pack a booking would draw on. */
  coveredBy: z.object({ subscriptionId: id, planName: z.string(), usesCredit: z.boolean() }).nullable(),
  /** Set when not covered. Clients switch on `reason`; `message` is for people. */
  refusal: z
    .object({
      reason: z.enum(['no_membership', 'not_covered', 'no_credits', 'period_ends', 'past_due', 'on_hold', 'not_started']),
      message: z.string(),
      /** Plans on sale that would admit them. */
      plans: z.array(NamedRef),
    })
    .nullable(),
});

export const MyClassSession = ClassSession.extend({ access: ClassAccess });

export const ListSessionsQuery = z.object({
  from: isoDateTime,
  to: isoDateTime,
  locationId: id.optional(),
});

export const ReservationStatus = z.enum(['booked', 'waitlisted', 'canceled']);

export const Reservation = z.object({
  id,
  sessionId: id,
  personId: id,
  status: ReservationStatus,
  /** 1-based place in the queue when waitlisted. */
  waitlistPosition: z.number().int().nullable(),
  checkedIn: z.boolean(),
  createdAt: z.iso.datetime(),
});

export const RosterEntry = Reservation.extend({
  person: z.object({ id, firstName: z.string(), lastName: z.string() }),
  /** Booked with a free trial. */
  trial: z.boolean(),
});
export const MyReservation = Reservation.extend({ session: ClassSession });

export const StaffBookBody = z.object({
  personId: id,
  /** Book even without an eligible membership, signed waivers or free capacity. */
  override: z.boolean().default(false),
});
export const MyBookBody = z.object({ sessionId: id });

// Attendance ----------------------------------------------------------------

/** A reason to refuse a check-in. Which ones do is up to the gym's settings, except `not_booked`. */
export const CheckinProblem = z.enum(['waiver_required', 'no_membership', 'no_credits', 'past_due', 'not_booked']);

export const Checkin = z.object({
  id,
  personId: id,
  sessionId: id.nullable(),
  appointmentId: id.nullable(),
  locationId: id,
  method: z.enum(['staff', 'app', 'kiosk']),
  checkedInAt: z.iso.datetime(),
  /** What the gym's rules or a staff member let pass. */
  problems: z.array(CheckinProblem),
});
export const MyCheckin = Checkin.extend({ /** The zone of its location. */ timezone: z.string() });
export const StaffCheckin = Checkin.extend({
  overrideReason: z.string().nullable(),
  overriddenByUserId: id.nullable(),
});

export const StaffCheckinBody = z.object({
  personId: id,
  /** Check in to a class or an appointment; omit both for an open-gym visit (locationId is then required). */
  sessionId: id.optional(),
  appointmentId: id.optional(),
  locationId: id.optional(),
  method: z.enum(['staff', 'kiosk']).default('staff'),
  override: z.boolean().default(false),
  /** Why the rules are set aside; required with `override`, and kept with the check-in. */
  reason: z.string().trim().min(3).max(200).optional(),
});
export const MyCheckinBody = z.object({
  /** One of these. */
  sessionId: id.optional(),
  appointmentId: id.optional(),
  /** The code shown at the gym, for gyms that ask for one. */
  gymCode: z.string().trim().max(40).optional(),
});

const CheckinPolicy = z.enum(['block', 'warn', 'allow']);
export const CheckinSettings = z.object({
  /** Kiosk and app check-in open this long before a class starts, and close when it ends. */
  opensMinutesBefore: z.number().int().min(5).max(240),
  /** `block` refuses, `warn` lets in and sends them to the front desk, `allow` lets in without a word. */
  waiverPolicy: CheckinPolicy,
  /** No membership or credits that cover the visit. */
  membershipPolicy: CheckinPolicy,
  /** The membership that would cover the visit has a failed payment. */
  pastDuePolicy: CheckinPolicy,
  /** Where members can check in with their own phone; `gym_code` and `kiosk_code` need a code that is shown at the gym. */
  appCheckin: z.enum(['off', 'anywhere', 'gym_code', 'kiosk_code']),
  /** Whether a kiosk also finds people by name and phone number. */
  kioskLookup: z.boolean(),
  /** Whether a kiosk offers a visit that is not for a class. */
  kioskOpenGym: z.boolean(),
  /** A second open-gym check-in within this time is the same visit. */
  repeatMinutes: z.number().int().min(1).max(1440),
});
export const UpdateCheckinSettingsBody = CheckinSettings.partial();
export const MyCheckinSettings = CheckinSettings.pick({ opensMinutesBefore: true, appCheckin: true, waiverPolicy: true });

/** A code to show at a location, for members who check in with their phone. */
export const GymCode = z.object({
  /** To type in. */
  code: z.string(),
  /** To put in a QR code: opens the check-in page with the code filled in. */
  url: z.string(),
});

/** What a member's device computes its rotating code from; see the checkin-code package. */
export const CheckinCodeCredential = z.object({
  id,
  /** 32 bytes, hex. */
  secret: z.string(),
  /** The device counts in this time, whatever its own clock says. */
  serverTime: z.iso.datetime(),
});

export const CheckinCredential = z.object({
  id,
  kind: z.enum(['qr', 'card_code', 'nfc']),
  label: z.string().nullable(),
  createdAt: z.iso.datetime(),
  lastUsedAt: z.iso.datetime().nullable(),
  status: z.enum(['active', 'revoked']),
});
export const CreateCheckinCredentialBody = z.object({
  kind: z.enum(['card_code', 'nfc']),
  /** What the reader yields. Leave out for a card code to have one made up. */
  value: z.string().trim().max(128).optional(),
  label: z.string().trim().max(60).optional(),
});
export const CreatedCheckinCredential = CheckinCredential.extend({
  /** A made-up card code. Shown only now: just a hash of it is kept. */
  value: z.string().nullable(),
});

/** A class or appointment someone can check in to now. One of the two ids is set. */
export const CheckinOption = z.object({
  sessionId: id.nullable(),
  appointmentId: id.nullable(),
  name: z.string(),
  startsAt: z.iso.datetime(),
  /** Without a booking, checking in books a free spot first. */
  booked: z.boolean(),
  checkedIn: z.boolean(),
});
export const ScanBody = z.object({ value: z.string().min(1).max(256) });
export const ScannedPerson = z.object({ id, firstName: z.string(), lastName: z.string() });

// Kiosks --------------------------------------------------------------------

export const Kiosk = z.object({
  id,
  locationId: id,
  name: z.string(),
  /** `waiting`: no tablet has entered its pairing code yet. */
  status: z.enum(['waiting', 'paired', 'revoked']),
  createdAt: z.iso.datetime(),
  lastSeenAt: z.iso.datetime().nullable(),
});
export const KioskWithCode = Kiosk.extend({
  /** To type on the tablet, once. */
  pairingCode: z.string(),
  pairingExpiresAt: z.iso.datetime(),
});
export const CreateKioskBody = z.object({ name: z.string().trim().min(1).max(60), locationId: id });
export const UpdateKioskBody = z.object({ name: z.string().trim().min(1).max(60) });

export const PairKioskBody = z.object({ code: z.string().trim().min(1).max(20) });
export const KioskStatus = z.object({
  gymName: z.string(),
  locationName: z.string(),
  timezone: z.string(),
  lookup: z.boolean(),
  /** For members who check in with their phone; null unless the gym asks them for a code. */
  gymCode: GymCode.nullable(),
});
export const KioskScanBody = z.object({
  value: z.string().min(1).max(256),
  /** Made up by the kiosk; a repeated request gets the same answer. */
  requestId: id,
});
export const KioskLookupBody = z.object({
  name: z.string().trim().min(1).max(160),
  phoneDigits: z.string().regex(/^\d{4}$/, 'Enter the last 4 digits of the phone number'),
  requestId: id,
});
/** Someone the kiosk may check in for the next two minutes. All it learns about them is here. */
export const KioskVisit = z.object({
  visitId: id,
  firstName: z.string(),
  options: z.array(CheckinOption),
  openGym: z.boolean(),
});
export const KioskCheckinBody = z.object({
  visitId: id,
  /** Null for an open-gym visit or an appointment. */
  sessionId: id.nullable(),
  appointmentId: id.nullable().default(null),
});
export const KioskCheckin = z.object({
  firstName: z.string(),
  className: z.string().nullable(),
  startsAt: z.iso.datetime().nullable(),
  alreadyCheckedIn: z.boolean(),
  /** Let in, but staff want a word. Not said why: the screen is public. */
  seeFrontDesk: z.boolean(),
});

// Documents -----------------------------------------------------------------

export const Document = z.object({
  id,
  orgId: id,
  name: z.string(),
  /** Members must sign the current version before booking or checking in. */
  required: z.boolean(),
  active: z.boolean(),
  version: z.number().int(),
  body: z.string(),
});

export const CreateDocumentBody = z.object({
  name: z.string().min(1).max(120),
  body: z.string().min(1).max(100_000),
  required: z.boolean().default(true),
});
export const UpdateDocumentBody = z.object({
  name: z.string().min(1).max(120).optional(),
  /** Changing the body publishes a new version that everyone must sign again. */
  body: z.string().min(1).max(100_000).optional(),
  required: z.boolean().optional(),
  active: z.boolean().optional(),
});

export const Signature = z.object({
  id,
  documentId: id,
  documentName: z.string(),
  version: z.number().int(),
  /** Whom it is for. */
  personId: id,
  personName: z.string(),
  signedName: z.string(),
  /** A guardian signed for a child. This counts for as long as the person is a child in a family. */
  byGuardian: z.boolean(),
  /** Which guardian, while the gym has their profile. */
  guardianId: id.nullable(),
  signedAt: z.iso.datetime(),
});

export const SignBody = z.object({
  /** The signer types their full name as their signature. */
  signedName: z.string().min(2).max(160),
  /** The version the signer was shown; rejected if a newer one has been published. */
  version: z.number().int(),
});
/** For a child, staff say which guardian signed in front of them. */
export const StaffSignBody = SignBody.extend({ guardianId: id.optional() });

export const MyDocument = Document.extend({ signed: z.boolean() });

/** What staff write about someone stays with staff. */
export const MyProfile = z.object({ person: Person.omit({ notes: true }), org: PublicOrg });

// Messaging -----------------------------------------------------------------

export const MessageChannel = z.enum(['email', 'sms']);
export const MessageCategory = z.enum(['transactional', 'marketing']);
export const MessageStatus = z.enum(['queued', 'sending', 'sent', 'delivered', 'bounced', 'complained', 'failed', 'skipped', 'canceled']);

export const Message = z.object({
  id,
  personId: id.nullable(),
  channel: MessageChannel,
  category: MessageCategory,
  /** The built-in template it came from, if any. */
  templateKey: z.string().nullable(),
  recipient: z.string(),
  recipientName: z.string().nullable(),
  subject: z.string().nullable(),
  /** The first words of the text. Null when the message carried a sign-in link. */
  excerpt: z.string().nullable(),
  status: MessageStatus,
  /** Why it was skipped or failed, in words staff can act on. */
  detail: z.string().nullable(),
  createdAt: z.iso.datetime(),
  /** While queued: the earliest it will go out. */
  sendAfter: z.iso.datetime(),
  sentAt: z.iso.datetime().nullable(),
});

export const MessageDetail = Message.extend({
  /** Null when the message carried a sign-in link, which staff may not see. */
  bodyText: z.string().nullable(),
  bodyHtml: z.string().nullable(),
});

export const ListMessagesQuery = z.object({
  personId: id.optional(),
  broadcastId: id.optional(),
  automationId: id.optional(),
  channel: MessageChannel.optional(),
  status: MessageStatus.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

const templateText = {
  /** Email only. */
  subject: z.string().max(250).optional(),
  body: z.string().min(1).max(20_000),
};

export const MessageTemplate = z.object({
  /** Null for a built-in template the gym has not changed. */
  id: id.nullable(),
  /** Set for built-in templates. */
  key: z.string().nullable(),
  name: z.string(),
  /** When a built-in template goes out. */
  description: z.string().nullable(),
  channel: MessageChannel,
  category: MessageCategory,
  subject: z.string().nullable(),
  body: z.string(),
  enabled: z.boolean(),
  /** Cannot be switched off. */
  locked: z.boolean(),
  /** A built-in template whose text the gym has changed. */
  customized: z.boolean(),
  /** Merge fields it may use, e.g. "person.firstName", written {{person.firstName}}. */
  fields: z.array(z.string()),
});

export const CreateTemplateBody = z.object({ name: z.string().min(1).max(120), channel: MessageChannel, category: MessageCategory, ...templateText });
export const UpdateTemplateBody = z.object({
  name: z.string().min(1).max(120).optional(),
  subject: templateText.subject,
  body: templateText.body.optional(),
  enabled: z.boolean().optional(),
});

export const PreviewMessageBody = z.object({
  channel: MessageChannel,
  category: MessageCategory,
  /** Key of the built-in template being edited; decides which merge fields are allowed. */
  templateKey: z.string().max(80).optional(),
  ...templateText,
});
export const MessagePreview = z.object({
  subject: z.string().nullable(),
  text: z.string(),
  html: z.string().nullable(),
  /** How many texts a carrier would bill for. Null for email. */
  smsSegments: z.number().int().nullable(),
});

/** Send to one person: one of the gym's own templates, or text written for this message. */
export const SendMessageBody = z.object({
  /** Made up by the client; sending the same id twice sends one message. */
  requestId: id,
  templateId: id.optional(),
  message: z.object({ channel: MessageChannel, ...templateText }).optional(),
});

export const TestMessageBody = PreviewMessageBody.extend({
  /** Where to send it. Defaults to the caller's own email address. */
  to: z.string().min(3).max(254).optional(),
});

const quietTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use 24-hour HH:MM');

const messagingSettings = {
  /** The address email comes from. Needed once the gym uses its own email account. */
  emailFrom: z.email().max(254).nullable(),
  /** Shown as the sender's name; the gym's name when null. */
  senderName: z.string().min(1).max(80).nullable(),
  replyTo: z.email().max(254).nullable(),
  /** Printed in marketing email, which cannot be sent without it. */
  postalAddress: z.string().min(1).max(300).nullable(),
  quietStart: quietTime,
  quietEnd: quietTime,
  /** Calling code assumed for phone numbers written without one, e.g. "1" or "44". */
  countryCode: z.string().regex(/^[1-9]\d{0,2}$/),
};

export const MessagingChannelStatus = z.object({
  /** The gym's own provider, or null when it uses the server's shared sender. */
  provider: z.string().nullable(),
  /** Whether messages can go out on this channel at all, by either route. */
  ready: z.boolean(),
  /** Whether marketing can go out: needs the gym's own account unless the server allows it on the shared sender. */
  marketingReady: z.boolean(),
  /** What is missing for marketing, in words. Null when ready. */
  marketingDetail: z.string().nullable(),
  /** The address to register at the gym's own provider. Null on the shared sender. */
  webhookUrl: z.string().nullable(),
});

export const MessagingSettings = z.object({ ...messagingSettings, email: MessagingChannelStatus, sms: MessagingChannelStatus });
export const UpdateMessagingSettingsBody = z.object(messagingSettings).partial();

export const MessagingProviderInfo = z.object({
  id: z.string(),
  displayName: z.string(),
  channel: MessageChannel,
  credentialFields: z.array(z.object({ key: z.string(), label: z.string(), help: z.string().optional(), secret: z.boolean() })),
  connected: z.boolean(),
  /** False when the server has no SECRETS_KEY, so keys cannot be stored. */
  connectable: z.boolean(),
  /** Register this at the provider first: some issue the signing secret asked for above only then. */
  webhookUrl: z.string(),
});

export const SetMessagingProviderBody = z.object({
  /** Null goes back to the server's shared sender. */
  provider: z.string().min(1).max(40).nullable(),
  /** Write-only. Omit to keep the keys already stored. */
  credentials: z.record(z.string().max(60), z.string().min(1).max(500)).optional(),
});

/** What someone agrees to receive. Email about their own bookings and payments always goes. */
export const MessagePreferences = z.object({
  marketingEmail: z.boolean(),
  marketingSms: z.boolean(),
  /** Texts about bookings and payments. */
  serviceSms: z.boolean(),
});
export const UpdateMessagePreferencesBody = MessagePreferences.partial();

export const PersonMessaging = MessagePreferences.extend({
  /** Addresses that will not be used, and why. */
  blocked: z.array(z.object({ channel: MessageChannel, address: z.string(), reason: z.enum(['bounce', 'complaint', 'stop', 'manual']) })),
});

export const UnsubscribeInfo = z.object({ orgName: z.string(), channel: MessageChannel, subscribed: z.boolean() });

// Accounts and staff invites ------------------------------------------------

export const ForgotPasswordBody = z.object({ email: z.email().max(254) });
export const ResetPasswordBody = z.object({ token: z.string().min(1).max(200), password: z.string().min(10).max(200) });
export const TokenBody = z.object({ token: z.string().min(1).max(200) });

export const StaffInvite = z.object({
  id,
  email: z.email(),
  name: z.string(),
  roleId: id,
  createdAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
});
export const CreateStaffInviteBody = z.object({ email: z.email().max(254), name: z.string().min(1).max(120), roleId: id });
export const StaffInviteIssued = z.object({
  invite: StaffInvite,
  /** Shown once. Works once; whoever opens it joins as this person. */
  url: z.string(),
  emailed: InviteEmail,
});
export const StaffInviteLookup = z.object({
  orgName: z.string(),
  roleName: z.string(),
  email: z.email(),
  name: z.string(),
  /** True: accept with the existing account's password. False: accepting creates the account with a new one. */
  hasAccount: z.boolean(),
});
export const AcceptStaffInviteBody = z.object({ token: z.string().min(1).max(200), password: z.string().min(1).max(200), name: z.string().min(1).max(120).optional() });

// Broadcasts ----------------------------------------------------------------

/** Which people. Every condition given must hold; none means everyone. */
export const AudienceFilter = z.object({
  personStatus: z.array(PersonStatus).max(3).optional(),
  /** Holds an active or past-due membership or pack of one of these plans. */
  planIds: z.array(id).max(50).optional(),
  /** Has not checked in for at least this many days (or never). */
  noCheckinDays: z.number().int().min(1).max(3650).optional(),
  /** Has checked in within this many days. */
  checkedInWithinDays: z.number().int().min(1).max(3650).optional(),
});

export const AudienceBody = z.object({ channel: MessageChannel, filter: AudienceFilter });
export const Audience = z.object({
  /** People who match the filter. */
  total: z.number().int(),
  /** Of those, how many can be sent marketing on this channel now. */
  reachable: z.number().int(),
  skipped: z.array(z.object({ reason: z.string(), count: z.number().int() })),
  sample: z.array(z.object({ personId: id, name: z.string() })),
});

export const CreateBroadcastBody = z.object({
  /** Made up by the client; repeating it returns the broadcast already created. */
  requestId: id,
  name: z.string().min(1).max(120),
  filter: AudienceFilter,
  templateId: id.optional(),
  message: z.object({ channel: MessageChannel, ...templateText }).optional(),
});

export const MessageCounts = z.object({
  /** Waiting or being sent. */
  pending: z.number().int(),
  /** Accepted by the provider, delivered or not yet reported. */
  sent: z.number().int(),
  delivered: z.number().int(),
  /** Failed, bounced or reported as spam. */
  failed: z.number().int(),
  skipped: z.number().int(),
  canceled: z.number().int(),
});

export const Broadcast = z.object({
  id,
  name: z.string(),
  channel: MessageChannel,
  subject: z.string().nullable(),
  body: z.string(),
  filter: AudienceFilter,
  /** preparing: messages are still being written. canceled: what had not gone out was stopped. */
  status: z.enum(['preparing', 'sending', 'done', 'canceled']),
  createdAt: z.iso.datetime(),
  counts: MessageCounts,
  skipReasons: z.array(z.object({ reason: z.string(), count: z.number().int() })),
});

// Automations ---------------------------------------------------------------

/** What starts an automation for a person. */
export const AutomationTrigger = z.discriminatedUnion('type', [
  z.object({ type: z.literal('lead_created') }),
  /** Someone becomes a member: created as active, or a lead turned active. */
  z.object({ type: z.literal('member_joined') }),
  z.object({ type: z.literal('membership_started') }),
  /** Canceled or expired with no other membership left. */
  z.object({ type: z.literal('membership_ended') }),
  z.object({ type: z.literal('first_checkin') }),
  /** An active member's last check-in was this many days ago. Once per lapse. */
  z.object({ type: z.literal('no_checkin'), days: z.number().int().min(1).max(365) }),
  /** A pack drops to this many credits. Once per pack. */
  z.object({ type: z.literal('credits_left'), credits: z.number().int().min(0).max(50) }),
]);

/** Checked when someone enters and again before every step; when they no longer hold, the person leaves. */
export const AutomationConditions = z.object({
  personStatus: z.array(PersonStatus).max(3).optional(),
  planIds: z.array(id).max(50).optional(),
});

export const AutomationStep = z.object({
  /** Wait after the previous step, or after the trigger for the first one. */
  delayHours: z.number().int().min(0).max(24 * 365),
  /** One of the gym's own templates; its channel and category apply. */
  templateId: id,
});

export const Automation = z.object({
  id,
  name: z.string(),
  status: z.enum(['active', 'paused']),
  trigger: AutomationTrigger,
  conditions: AutomationConditions,
  steps: z.array(AutomationStep),
  createdAt: z.iso.datetime(),
  /** People in it now, and people who have been through it. */
  runs: z.object({ active: z.number().int(), finished: z.number().int() }),
  counts: MessageCounts,
});

const automationFields = {
  name: z.string().min(1).max(120),
  trigger: AutomationTrigger,
  conditions: AutomationConditions,
  steps: z.array(AutomationStep).min(1).max(20),
};
/** New automations start paused. */
export const CreateAutomationBody = z.object(automationFields);
export const UpdateAutomationBody = z.object({ ...automationFields, status: z.enum(['active', 'paused']) }).partial();

export const AutomationPreset = z.object({ key: z.string(), name: z.string(), description: z.string() });
export const CreateFromPresetBody = z.object({ preset: z.string().min(1).max(60) });

export const AutomationDryRunBody = z.object({ trigger: AutomationTrigger, conditions: AutomationConditions });
export const AutomationDryRun = z.object({
  /** How many people would have entered in the last 30 days, or for no_checkin would enter if it were switched on now. */
  total: z.number().int(),
  basis: z.enum(['last_30_days', 'now']),
  sample: z.array(z.object({ personId: id, name: z.string() })),
});

export const AutomationRun = z.object({
  id,
  personId: id,
  personName: z.string(),
  status: z.enum(['active', 'finished', 'stopped']),
  /** Why it stopped early, e.g. the conditions no longer held. */
  detail: z.string().nullable(),
  stepsDone: z.number().int(),
  /** When the next step is due; null when over. */
  nextStepAt: z.iso.datetime().nullable(),
  startedAt: z.iso.datetime(),
});

// Coaches ---------------------------------------------------------------------

const httpsUrl = z.url({ protocol: /^https$/, error: 'Use an address that starts with https://' }).max(500);
const publicProfile = {
  name: z.string().trim().min(1).max(120),
  photoUrl: httpsUrl.nullable(),
  bio: z.string().trim().max(2000).nullable(),
};

/** What members see of a coach. */
export const PublicCoach = z.object({ userId: id, name: z.string(), photoUrl: z.string().nullable(), bio: z.string().nullable() });

export const Qualification = z.object({
  name: z.string(),
  /** The class type that needs it; null = every class. */
  classType: NamedRef.nullable(),
  /** The last day it is valid. Null = it does not expire. */
  expiresOn: z.string().nullable(),
});

export const Coach = PublicCoach.extend({
  email: z.string(),
  active: z.boolean(),
  /** The class types they can lead; null = all of them. */
  classTypes: z.array(NamedRef).nullable(),
  qualifications: z.array(Qualification),
  /** Whether they have given any weekly hours. Until then nobody knows when they are free, and no class is flagged for it. */
  hasHours: z.boolean(),
});

/** `classTypeIds` null = can lead every class. */
export const SaveCoachBody = z.object({ ...publicProfile, active: z.boolean(), classTypeIds: z.array(id).max(200).nullable() });
export const UpdateMyCoachProfileBody = z.object(publicProfile);
export const SaveQualificationsBody = z.object({
  qualifications: z.array(z.object({ name: z.string().trim().min(1).max(120), classTypeId: id.nullable(), expiresOn: isoDate.nullable() })).max(50),
});

const hourRange = {
  startTime: localTime,
  /** Later than startTime on the same day; 24:00 means midnight at the end of it. */
  endTime: z.string().regex(/^(([01]\d|2[0-3]):[0-5]\d|24:00)$/, 'Use 24-hour HH:MM, up to 24:00'),
};
export const HourRange = z.object(hourRange);
export const WeeklyHours = z.object({ locationId: id, weekday: z.number().int().min(0).max(6), ...hourRange });
/** Hours on one date at one location, in place of the weekly ones. No ranges = not there that day. */
export const DateHours = z.object({ locationId: id, date: z.string(), ranges: z.array(HourRange) });
export const CoachHours = z.object({ weekly: z.array(WeeklyHours), dates: z.array(DateHours) });
export const SaveWeeklyHoursBody = z.object({ weekly: z.array(WeeklyHours).max(200) });
export const SaveDateHoursBody = z.object({ ranges: z.array(HourRange).max(12) });

export const TimeOffStatus = z.enum(['requested', 'approved', 'declined', 'canceled']);
/** A class that needs somebody else while its coach is away. */
export const AffectedClass = z.object({
  sessionId: id,
  name: z.string(),
  startsAt: z.iso.datetime(),
  location: z.string(),
  timezone: z.string(),
  role: CoachRole,
  coverRequested: z.boolean(),
});
/** An appointment that has to move or be canceled while its coach is away. */
export const AffectedAppointment = z.object({
  appointmentId: id,
  name: z.string(),
  startsAt: z.iso.datetime(),
  location: z.string(),
  timezone: z.string(),
});
export const TimeOff = z.object({
  id,
  userId: id,
  coachName: z.string(),
  startsOn: z.string(),
  endsOn: z.string(),
  /** Leaves at this time on the first day; null = away all of it. */
  startTime: z.string().nullable(),
  /** Back at this time on the last day; null = away all of it. */
  endTime: z.string().nullable(),
  reason: z.string().nullable(),
  status: TimeOffStatus,
  decisionNote: z.string().nullable(),
  createdAt: z.iso.datetime(),
  /** Their classes in that time that have not begun. Once approved, these need cover. */
  classes: z.array(AffectedClass),
  appointments: z.array(AffectedAppointment),
});
export const RequestTimeOffBody = z.object({
  /** Made by the client; the same id never makes a second request. */
  requestId: id,
  /** Someone other than yourself: needs coach.manage, and is approved at once. */
  userId: id.optional(),
  startsOn: isoDate,
  endsOn: isoDate,
  startTime: localTime.nullable().default(null),
  endTime: localTime.nullable().default(null),
  reason: z.string().trim().max(500).optional(),
});
export const DecideTimeOffBody = z.object({
  approve: z.boolean(),
  note: z.string().trim().max(500).optional(),
  /** On approval, ask colleagues to cover every class it leaves without its coach. */
  askForCover: z.boolean().default(false),
});
export const ListTimeOffQuery = z.object({ status: TimeOffStatus.optional(), userId: id.optional() });

/** A coach and what speaks against them for a class; nothing = qualified and free. */
export const CoachCandidate = z.object({ userId: id, name: z.string(), issues: z.array(CoachIssue) });
export const AssignScope = z.enum(['this', 'following']);
export const CheckCoachesBody = z
  .object({
    locationId: id,
    classTypeId: id.nullable(),
    durationMinutes: z.number().int().min(5).max(600),
    /** A one-off class. */
    startsAt: isoDateTime.optional(),
    /** A recurring class: checked over the next four weeks. */
    series: z
      .object({ weekdays: z.array(z.number().int().min(0).max(6)).min(1).max(7), startTime: localTime, startsOn: isoDate, endsOn: isoDate.nullable() })
      .optional(),
  })
  .refine((b) => (b.startsAt === undefined) !== (b.series === undefined), 'Give either startsAt or series');
export const AssignCoachesBody = z.object({
  coachUserId: id.nullable(),
  assistantUserIds: z.array(id).max(10).default([]),
  /** `following`: this session, the later ones and the recurring class itself. Sessions with their own coaches keep them. */
  scope: AssignScope.default('this'),
  /** Assign even though something speaks against it. */
  allowIssues: z.boolean().default(false),
});
export const AssignCoachesResult = z.object({ session: StaffClassSession, changed: z.number().int(), /** Later sessions that kept their own coaches. */ kept: z.number().int() });

export const CoverStatus = z.enum(['open', 'filled', 'canceled', 'expired']);
export const CoverRequest = z.object({
  id,
  status: CoverStatus,
  session: z.object({ id, name: z.string(), startsAt: z.iso.datetime(), endsAt: z.iso.datetime(), location: z.string(), timezone: z.string() }),
  role: CoachRole,
  coach: z.object({ userId: id, name: z.string() }),
  note: z.string().nullable(),
  respondBy: z.iso.datetime(),
  /** Whether managers were told that nobody had accepted. */
  escalated: z.boolean(),
  acceptedBy: z.object({ userId: id, name: z.string() }).nullable(),
  /** Everyone who was asked. A coach who was asked sees only their own answer. */
  asked: z.array(z.object({ userId: id, name: z.string(), answer: z.enum(['accepted', 'declined']).nullable() })),
  createdAt: z.iso.datetime(),
});
export const RequestCoverBody = z.object({
  /** Made by the client; the same id never makes a second request. */
  requestId: id,
  /** Whose place needs taking. Yourself unless you manage the schedule. */
  userId: id.optional(),
  note: z.string().trim().max(500).optional(),
  /** Managers are told if nobody has accepted by then. Default: a day from now, or halfway to the class if that is sooner. */
  respondBy: isoDateTime.optional(),
});

export const MyCoachingClass = ClassSession.extend({
  role: CoachRole,
  cover: z.object({ id, userId: id, respondBy: z.iso.datetime(), escalated: z.boolean() }).nullable(),
});
/** Someone on a coach's roster, with what the coach should know before class. */
export const CoachRosterEntry = RosterEntry.extend({
  /** Has never checked in to a class or open gym before this one. */
  isNew: z.boolean(),
  /** Required documents they have not signed. */
  unsigned: z.array(z.string()),
});
export const MyCoachingClassDetail = MyCoachingClass.extend({ roster: z.array(CoachRosterEntry) });
export const CalendarFeed = z.object({ createdAt: z.iso.datetime().nullable() });
/** The address is shown this once: only a fingerprint of it is stored. */
export const CalendarFeedIssued = z.object({ url: z.string(), createdAt: z.iso.datetime() });

export const PayBasis = z.enum(['class', 'hour', 'head']);
/** What a coach is paid for: leading or assisting a class, or an appointment. */
export const PayRole = z.enum(['lead', 'assistant', 'appointment']);
export const PayRate = z.object({
  id,
  role: PayRole,
  basis: PayBasis,
  /** Minor units of the gym's currency per class, per hour or per person who came. */
  amount: z.number().int(),
  effectiveFrom: z.string(),
  /** False once a closed period has used it. */
  removable: z.boolean(),
});
/** What only holders of payroll.read see of a coach. */
export const CoachPrivate = z.object({ notes: z.string(), currency: z.string(), rates: z.array(PayRate) });
export const SaveCoachNotesBody = z.object({ notes: z.string().trim().max(5000) });
export const AddPayRateBody = z.object({ role: PayRole, basis: PayBasis, amount: minorUnits, effectiveFrom: isoDate });

export const PayPeriod = z.object({ id, startsOn: z.string(), endsOn: z.string(), currency: z.string(), closedAt: z.iso.datetime().nullable() });
export const CreatePayPeriodBody = z.object({ startsOn: isoDate, endsOn: isoDate });
export const PayLine = z.object({
  userId: id,
  coachName: z.string(),
  /** With role `appointment`, the id of the appointment. */
  sessionId: id,
  className: z.string(),
  location: z.string(),
  timezone: z.string(),
  startsAt: z.iso.datetime(),
  role: PayRole,
  minutes: z.number().int(),
  /** People who checked in. */
  attended: z.number().int(),
  /** Null = the coach had no rate on that day, so the class counts for hours only. */
  basis: PayBasis.nullable(),
  rate: z.number().int().nullable(),
  amount: z.number().int().nullable(),
});
export const PayCorrection = z.object({
  id,
  userId: id,
  coachName: z.string(),
  minutes: z.number().int(),
  amount: z.number().int(),
  reason: z.string(),
  createdAt: z.iso.datetime(),
});
export const PayTotal = z.object({
  userId: id,
  coachName: z.string(),
  classes: z.number().int(),
  /** Corrections included. */
  minutes: z.number().int(),
  attended: z.number().int(),
  classAmount: z.number().int(),
  correctionAmount: z.number().int(),
  amount: z.number().int(),
  /** Classes without a rate, which add nothing to the amount. */
  unrated: z.number().int(),
});
/** An open period is worked out from the schedule each time; a closed one never changes. */
export const PayReport = z.object({
  period: PayPeriod,
  totals: z.array(PayTotal),
  lines: z.array(PayLine),
  corrections: z.array(PayCorrection),
  /** Classes in the period that have ended without a coach on record. */
  uncoached: z.array(z.object({ sessionId: id, className: z.string(), startsAt: z.iso.datetime(), timezone: z.string() })),
});
export const AddPayCorrectionBody = z
  .object({
    /** Made by the client; the same id never makes a second correction. */
    requestId: id,
    userId: id,
    minutes: z.number().int().min(-100_000).max(100_000).default(0),
    amount: z.number().int().min(-100_000_000).max(100_000_000).default(0),
    reason: z.string().trim().min(1).max(300),
  })
  .refine((b) => b.minutes !== 0 || b.amount !== 0, 'Give a number of minutes or an amount');
/** Refused with `missing_rates` (409) while classes have no rate, unless that is confirmed here. */
export const ClosePayPeriodBody = z.object({ allowMissingRates: z.boolean().default(false) });

// Reports ---------------------------------------------------------------------

const calendarDate = z.iso.date();
export const DateRange = z.object({ from: calendarDate, to: calendarDate });
export const ReportBucket = z.enum(['day', 'week', 'month']);

export const ReportQuery = z.object({
  period: z.enum(Object.keys(REPORT_PERIODS) as [ReportPeriod, ...ReportPeriod[]]).optional(),
  /** Instead of a period: calendar dates, both included. */
  from: calendarDate.optional(),
  to: calendarDate.optional(),
  /** What one row of a report over time covers; chosen by the length of the period when left out. Weeks start on Monday. */
  bucket: ReportBucket.optional(),
  /** Only for reports that can be split by location. */
  locationId: id.optional(),
});

const ReportUnit = z.enum(['text', 'date', 'money', 'count', 'decimal', 'percent']);
/** Money is in minor units of the row's currency, a percentage is a fraction of 1. Null = there is nothing to divide by, or it does not apply. */
const ReportValue = z.union([z.string(), z.number(), z.null()]);

export const ReportTile = z.object({
  metric: z.enum(Object.keys(METRICS) as [MetricKey, ...MetricKey[]]),
  label: z.string(),
  definition: z.string(),
  unit: ReportUnit,
  better: z.enum(['up', 'down']).nullable(),
  /** Set for money. Currencies are never added together: there is one tile for each. */
  currency: z.string().nullable(),
  value: z.number().nullable(),
  /** The same figure for the period before; null for a figure as of now. */
  previous: z.number().nullable(),
});

export const ReportColumn = z.object({ key: z.string(), label: z.string(), unit: ReportUnit, definition: z.string().nullable() });

export const ReportSection = z.object({
  key: z.string(),
  title: z.string(),
  note: z.string().nullable(),
  /**
   * How to draw it. `line`, `columns` and `stacked` have a date on the x-axis and the columns in `y` as series;
   * those in `down` are stacked below zero, though their values are positive. `bars` compares the rows by one column; `grid` shades the number cells.
   */
  chart: z
    .discriminatedUnion('type', [
      z.object({ type: z.enum(['line', 'columns']), y: z.array(z.string()).min(1) }),
      z.object({ type: z.literal('stacked'), y: z.array(z.string()), down: z.array(z.string()) }),
      z.object({ type: z.literal('bars'), y: z.array(z.string()).length(1) }),
      z.object({ type: z.literal('grid') }),
    ])
    .nullable(),
  columns: z.array(ReportColumn),
  /** One value per column key. A row about a person also has `personId`, and one with money `currency`. */
  rows: z.array(z.record(z.string(), ReportValue)),
});

const ReportFrame = z.object({
  range: DateRange,
  /** What the figures are compared with. */
  previous: DateRange,
  /** The calendar the dates are on. Classes and visits go by the time zone of their location. */
  timezone: z.string(),
  /** The last day is today, so its figures are not final. */
  partial: z.boolean(),
});

export const Report = ReportFrame.extend({
  report: z.enum(REPORT_KEYS),
  title: z.string(),
  bucket: ReportBucket,
  tiles: z.array(ReportTile),
  sections: z.array(ReportSection),
});

/** The main figures of every report the caller may see. */
export const ReportOverview = ReportFrame.extend({ tiles: z.array(ReportTile.extend({ report: z.enum(REPORT_KEYS) })) });

export const ReportSummaryFrequency = z.enum(['weekly', 'monthly']);
/** The caller's own summary email; null = none. */
export const ReportSummary = z.object({ frequency: ReportSummaryFrequency.nullable() });
