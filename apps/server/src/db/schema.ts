import { CANCEL_REASON_KEYS, HOLD_REASON_KEYS, type api, type EventPayload, type EventType, type PushKind, type PushLink } from '@openjim/contracts';
import { DISTANCE_UNITS, LOAD_UNITS, PART_KINDS, SCORINGS } from '@openjim/training';
import { sql } from 'drizzle-orm';
import { bigint, boolean, char, date, integer, jsonb, pgTable, primaryKey, smallint, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { z } from 'zod';

/**
 * Typed view of the tables for queries. The SQL files in ./migrations are the
 * source of truth for the schema (they also carry row-level security, which
 * this file does not express); keep the two in step.
 */
const createdAt = timestamp('created_at', { withTimezone: true }).notNull().defaultNow();

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: text('email').notNull(),
  name: text('name').notNull(),
  passwordHash: text('password_hash'),
  emailVerifiedAt: timestamp('email_verified_at', { withTimezone: true }),
  createdAt,
});

export const userTokens = pgTable(
  'user_tokens',
  {
    userId: uuid('user_id').notNull(),
    purpose: text('purpose', { enum: ['reset', 'verify'] }).notNull(),
    tokenHash: text('token_hash').notNull(),
    viaOrgId: uuid('via_org_id'),
    createdAt,
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
  },
  (t) => [primaryKey({ columns: [t.userId, t.purpose] })],
);

export const sessions = pgTable('sessions', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull(),
  tokenHash: text('token_hash').notNull(),
  createdAt,
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
});

export const orgs = pgTable('orgs', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  slug: text('slug').notNull(),
  defaultCurrency: char('default_currency', { length: 3 }).notNull().default('USD'),
  paymentProvider: text('payment_provider'),
  brandColor: text('brand_color'),
  createdAt,
});

export const locations = pgTable('locations', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  name: text('name').notNull(),
  timezone: text('timezone').notNull(),
  createdAt,
});

export const roles = pgTable('roles', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  name: text('name').notNull(),
  isOwner: boolean('is_owner').notNull().default(false),
  permissions: text('permissions').array().notNull().default([]),
  createdAt,
});

export const orgMembers = pgTable(
  'org_members',
  {
    orgId: uuid('org_id').notNull(),
    userId: uuid('user_id').notNull(),
    roleId: uuid('role_id').notNull(),
    createdAt,
  },
  (t) => [primaryKey({ columns: [t.orgId, t.userId] })],
);

export const staffInvites = pgTable('staff_invites', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  email: text('email').notNull(),
  name: text('name').notNull(),
  roleId: uuid('role_id').notNull(),
  tokenHash: text('token_hash').notNull(),
  invitedBy: uuid('invited_by'),
  createdAt,
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  acceptedAt: timestamp('accepted_at', { withTimezone: true }),
});

export const outboxEvents = pgTable('outbox_events', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  // Only `emit` writes here, and it checks the payload against the type's schema.
  type: text('type').$type<EventType>().notNull(),
  payload: jsonb('payload').$type<EventPayload<EventType>>().notNull(),
  occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
  dispatchedAt: timestamp('dispatched_at', { withTimezone: true }),
});

// Phase 1 ---------------------------------------------------------------------

const tz = (name: string) => timestamp(name, { withTimezone: true });

export const people = pgTable('people', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  userId: uuid('user_id'),
  firstName: text('first_name').notNull(),
  lastName: text('last_name').notNull(),
  email: text('email'),
  phone: text('phone'),
  status: text('status', { enum: ['lead', 'active', 'inactive'] }).notNull().default('lead'),
  notes: text('notes'),
  inviteCodeHash: text('invite_code_hash'),
  inviteExpiresAt: timestamp('invite_expires_at', { withTimezone: true }),
  leadStage: text('lead_stage', { enum: ['new', 'contacted', 'trial_booked', 'lost'] }).notNull().default('new'),
  leadSource: text('lead_source'),
  leadCampaign: jsonb('lead_campaign').$type<z.infer<typeof api.LeadCampaign>>(),
  leadOwnerUserId: uuid('lead_owner_user_id'),
  leadLostReason: text('lead_lost_reason'),
  followUpOn: date('follow_up_on'),
  leadConvertedAt: timestamp('lead_converted_at', { withTimezone: true }),
  /** Set by a trigger. */
  leadSince: timestamp('lead_since', { withTimezone: true }),
  createdAt,
  /** They deleted their account. The row says nothing about them any more, and triggers keep it that way. */
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
});

export const families = pgTable('families', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  payerId: uuid('payer_id'),
  createdAt,
});

export const familyMembers = pgTable(
  'family_members',
  {
    orgId: uuid('org_id').notNull(),
    familyId: uuid('family_id').notNull(),
    personId: uuid('person_id').notNull(),
    role: text('role', { enum: ['guardian', 'adult', 'child'] }).notNull(),
    createdAt,
  },
  (t) => [primaryKey({ columns: [t.orgId, t.personId] })],
);

export const plans = pgTable('plans', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  name: text('name').notNull(),
  description: text('description'),
  kind: text('kind', { enum: ['recurring', 'pack', 'drop_in'] }).notNull(),
  priceAmount: integer('price_amount').notNull(),
  currency: char('currency', { length: 3 }).notNull(),
  intervalUnit: text('interval_unit', { enum: ['week', 'month', 'year'] }),
  intervalCount: integer('interval_count'),
  classCredits: integer('class_credits'),
  expiresAfterDays: integer('expires_after_days'),
  allClasses: boolean('all_classes').notNull().default(true),
  openGym: boolean('open_gym').notNull().default(true),
  appointmentTypeIds: uuid('appointment_type_ids').array().notNull().default([]),
  taxRateId: uuid('tax_rate_id'),
  holdFeeAmount: integer('hold_fee_amount').notNull().default(0),
  membersMayChoose: boolean('members_may_choose').notNull().default(false),
  /** The gym's free trial: not listed and not for sale. */
  trial: boolean('trial').notNull().default(false),
  active: boolean('active').notNull().default(true),
  createdAt,
});

export const classTypes = pgTable('class_types', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  name: text('name').notNull(),
  active: boolean('active').notNull().default(true),
  createdAt,
});

export const planClassTypes = pgTable(
  'plan_class_types',
  {
    orgId: uuid('org_id').notNull(),
    planId: uuid('plan_id').notNull(),
    classTypeId: uuid('class_type_id').notNull(),
  },
  (t) => [primaryKey({ columns: [t.planId, t.classTypeId] })],
);

export const taxRates = pgTable('tax_rates', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  name: text('name').notNull(),
  ratePpm: integer('rate_ppm').notNull(),
  inclusive: boolean('inclusive').notNull(),
  active: boolean('active').notNull().default(true),
  createdAt,
});

export const providerCustomers = pgTable(
  'provider_customers',
  {
    orgId: uuid('org_id').notNull(),
    personId: uuid('person_id').notNull(),
    provider: text('provider').notNull(),
    providerCustomerId: text('provider_customer_id').notNull(),
    createdAt,
  },
  (t) => [primaryKey({ columns: [t.orgId, t.personId, t.provider] })],
);

export const paymentMethods = pgTable('payment_methods', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  personId: uuid('person_id').notNull(),
  provider: text('provider').notNull(),
  providerMethodId: text('provider_method_id').notNull(),
  kind: text('kind').notNull(),
  brand: text('brand'),
  last4: text('last4'),
  isDefault: boolean('is_default').notNull().default(false),
  createdAt,
});

export const subscriptions = pgTable('subscriptions', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  personId: uuid('person_id').notNull(),
  planId: uuid('plan_id').notNull(),
  status: text('status', { enum: ['active', 'past_due', 'canceled', 'expired'] }).notNull(),
  priceAmount: integer('price_amount').notNull(),
  currency: char('currency', { length: 3 }).notNull(),
  paymentMethodId: uuid('payment_method_id'),
  startedAt: tz('started_at').notNull().defaultNow(),
  currentPeriodStart: tz('current_period_start').notNull().defaultNow(),
  currentPeriodEnd: tz('current_period_end'),
  cancelAtPeriodEnd: boolean('cancel_at_period_end').notNull().default(false),
  cancelReason: text('cancel_reason', { enum: CANCEL_REASON_KEYS }),
  creditsRemaining: integer('credits_remaining'),
  billingTimezone: text('billing_timezone').notNull().default('UTC'),
  billingAnchor: tz('billing_anchor'),
  billingDay: integer('billing_day'),
  requestId: uuid('request_id'),
  endedAt: tz('ended_at'),
  createdAt,
});

export const billingSettings = pgTable('billing_settings', {
  orgId: uuid('org_id').primaryKey(),
  billingDay: integer('billing_day'),
  memberHolds: text('member_holds', { enum: ['off', 'request', 'start'] }).notNull(),
  memberHoldMaxDays: integer('member_hold_max_days').notNull(),
  memberHoldsPerYear: integer('member_holds_per_year').notNull(),
  memberPlanChanges: text('member_plan_changes', { enum: ['off', 'renewal', 'now'] }).notNull().default('off'),
});

export const membershipHolds = pgTable('membership_holds', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  subscriptionId: uuid('subscription_id').notNull(),
  status: text('status', { enum: ['requested', 'declined', 'scheduled', 'active', 'ended', 'canceled'] }).notNull(),
  startsAt: tz('starts_at').notNull(),
  endsAt: tz('ends_at'),
  timezone: text('timezone').notNull(),
  reason: text('reason', { enum: HOLD_REASON_KEYS }).notNull(),
  note: text('note'),
  byMember: boolean('by_member').notNull(),
  feeAmount: integer('fee_amount').notNull(),
  nextFeeAt: tz('next_fee_at'),
  bookings: text('bookings', { enum: ['cancel', 'keep'] }),
  bookingsCanceledAt: tz('bookings_canceled_at'),
  timeReturned: boolean('time_returned').notNull().default(false),
  requestId: uuid('request_id').notNull(),
  createdBy: uuid('created_by'),
  createdAt,
});

export const planSwitches = pgTable('plan_switches', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  subscriptionId: uuid('subscription_id').notNull(),
  status: text('status', { enum: ['scheduled', 'charging', 'applied', 'failed', 'canceled'] }).notNull(),
  fromPlanId: uuid('from_plan_id').notNull(),
  toPlanId: uuid('to_plan_id').notNull(),
  priceAmount: integer('price_amount').notNull(),
  invoiceId: uuid('invoice_id'),
  credits: integer('credits'),
  billingAnchor: tz('billing_anchor'),
  billingDay: integer('billing_day'),
  payBackAmount: integer('pay_back_amount').notNull().default(0),
  byMember: boolean('by_member').notNull().default(false),
  appliedAt: tz('applied_at'),
  requestId: uuid('request_id').notNull(),
  createdBy: uuid('created_by'),
  createdAt,
});

export const invoices = pgTable('invoices', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  personId: uuid('person_id'),
  payerId: uuid('payer_id'),
  subscriptionId: uuid('subscription_id'),
  collectOnRenewal: boolean('collect_on_renewal').notNull().default(false),
  status: text('status', { enum: ['open', 'paid', 'void', 'uncollectible'] }).notNull(),
  description: text('description').notNull(),
  amount: integer('amount').notNull(),
  taxAmount: integer('tax_amount').notNull().default(0),
  currency: char('currency', { length: 3 }).notNull(),
  periodStart: tz('period_start'),
  periodEnd: tz('period_end'),
  attemptCount: integer('attempt_count').notNull().default(0),
  nextAttemptAt: tz('next_attempt_at'),
  paidAt: tz('paid_at'),
  createdAt,
});

export const invoiceLines = pgTable('invoice_lines', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  invoiceId: uuid('invoice_id').notNull(),
  position: integer('position').notNull(),
  kind: text('kind', { enum: ['plan', 'product', 'appointment', 'fee'] }).notNull(),
  planId: uuid('plan_id'),
  description: text('description').notNull(),
  quantity: integer('quantity').notNull(),
  unitAmount: integer('unit_amount').notNull(),
  taxRateId: uuid('tax_rate_id'),
  taxName: text('tax_name'),
  taxRatePpm: integer('tax_rate_ppm'),
  taxInclusive: boolean('tax_inclusive').notNull().default(false),
  taxAmount: integer('tax_amount').notNull().default(0),
  amount: integer('amount').notNull(),
  variantId: uuid('variant_id'),
  wholeAmount: integer('whole_amount'),
  discountAmount: integer('discount_amount').notNull().default(0),
  discountReason: text('discount_reason'),
  costAmount: integer('cost_amount'),
});

export const payments = pgTable('payments', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  invoiceId: uuid('invoice_id').notNull(),
  provider: text('provider').notNull(),
  providerPaymentId: text('provider_payment_id'),
  status: text('status', { enum: ['succeeded', 'pending', 'failed'] }).notNull(),
  amount: integer('amount').notNull(),
  refundedAmount: integer('refunded_amount').notNull().default(0),
  currency: char('currency', { length: 3 }).notNull(),
  failureReason: text('failure_reason'),
  note: text('note'),
  idempotencyKey: text('idempotency_key').notNull(),
  /** When the money arrived; the database sets it. */
  settledAt: tz('settled_at'),
  providerCustomerId: text('provider_customer_id'),
  providerMethodId: text('provider_method_id'),
  offSession: boolean('off_session').notNull().default(true),
  tender: text('tender', { enum: ['cash', 'terminal', 'reader'] }),
  providerReaderId: text('provider_reader_id'),
  /** Set when an overdue invoice was charged because the payment method changed, which is not one of the scheduled retries. */
  methodChangedBy: text('method_changed_by', { enum: ['member', 'staff'] }),
  createdAt,
});

export const classSeries = pgTable('class_series', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  locationId: uuid('location_id').notNull(),
  classTypeId: uuid('class_type_id'),
  name: text('name').notNull(),
  description: text('description'),
  coachUserId: uuid('coach_user_id'),
  weekdays: smallint('weekdays').array().notNull(),
  startTime: text('start_time').notNull(),
  durationMinutes: integer('duration_minutes').notNull(),
  capacity: integer('capacity').notNull(),
  startsOn: date('starts_on', { mode: 'string' }).notNull(),
  endsOn: date('ends_on', { mode: 'string' }),
  active: boolean('active').notNull().default(true),
  generatedThrough: date('generated_through', { mode: 'string' }),
  programId: uuid('program_id'),
  createdAt,
});

export const classSessions = pgTable('class_sessions', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  locationId: uuid('location_id').notNull(),
  seriesId: uuid('series_id'),
  classTypeId: uuid('class_type_id'),
  name: text('name').notNull(),
  coachUserId: uuid('coach_user_id'),
  startsAt: tz('starts_at').notNull(),
  endsAt: tz('ends_at').notNull(),
  capacity: integer('capacity').notNull(),
  status: text('status', { enum: ['scheduled', 'canceled'] }).notNull().default('scheduled'),
  canceledAt: tz('canceled_at'),
  ownCoaches: boolean('own_coaches').notNull().default(false),
  createdAt,
});

export const reservations = pgTable('reservations', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  sessionId: uuid('session_id').notNull(),
  personId: uuid('person_id').notNull(),
  status: text('status', { enum: ['booked', 'waitlisted', 'canceled'] }).notNull(),
  subscriptionId: uuid('subscription_id'),
  creditHeld: boolean('credit_held').notNull().default(false),
  /** When they got a spot, later than createdAt for someone from the waitlist; the database sets it. */
  bookedAt: tz('booked_at'),
  createdAt,
  canceledAt: tz('canceled_at'),
});

export const checkins = pgTable('checkins', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  personId: uuid('person_id').notNull(),
  sessionId: uuid('session_id'),
  appointmentId: uuid('appointment_id'),
  locationId: uuid('location_id').notNull(),
  method: text('method', { enum: ['staff', 'app', 'kiosk'] }).notNull(),
  checkedInAt: tz('checked_in_at').notNull().defaultNow(),
  problems: text('problems').array().notNull().default([]),
  overrideReason: text('override_reason'),
  overriddenByUserId: uuid('overridden_by_user_id'),
});

export const documents = pgTable('documents', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  name: text('name').notNull(),
  required: boolean('required').notNull().default(true),
  active: boolean('active').notNull().default(true),
  version: integer('version').notNull().default(1),
  createdAt,
});

export const documentVersions = pgTable(
  'document_versions',
  {
    orgId: uuid('org_id').notNull(),
    documentId: uuid('document_id').notNull(),
    version: integer('version').notNull(),
    body: text('body').notNull(),
    publishedAt: tz('published_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.documentId, t.version] })],
);

export const signatures = pgTable('signatures', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  documentId: uuid('document_id').notNull(),
  version: integer('version').notNull(),
  personId: uuid('person_id').notNull(),
  guardianId: uuid('guardian_id'),
  byGuardian: boolean('by_guardian').notNull().default(false),
  signedName: text('signed_name').notNull(),
  signedByUserId: uuid('signed_by_user_id'),
  ip: text('ip'),
  userAgent: text('user_agent'),
  signedAt: tz('signed_at').notNull().defaultNow(),
});

export const refunds = pgTable('refunds', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  paymentId: uuid('payment_id').notNull(),
  provider: text('provider').notNull(),
  providerRefundId: text('provider_refund_id'),
  status: text('status', { enum: ['pending', 'succeeded', 'failed'] }).notNull(),
  amount: integer('amount').notNull(),
  taxAmount: integer('tax_amount').notNull().default(0),
  currency: char('currency', { length: 3 }).notNull(),
  reason: text('reason'),
  idempotencyKey: text('idempotency_key').notNull(),
  requestId: uuid('request_id'),
  planSwitchId: uuid('plan_switch_id'),
  createdAt,
});

export const paymentProviderCredentials = pgTable(
  'payment_provider_credentials',
  {
    orgId: uuid('org_id').notNull(),
    provider: text('provider').notNull(),
    sealed: text('sealed').notNull(),
    updatedAt: tz('updated_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.provider] })],
);

// Messaging -------------------------------------------------------------------

const channel = () => text('channel', { enum: ['email', 'sms'] }).notNull();
const anyChannel = () => text('channel', { enum: ['email', 'sms', 'push'] }).notNull();
const category = () => text('category', { enum: ['transactional', 'marketing'] }).notNull();

export const orgMessagingSettings = pgTable('org_messaging_settings', {
  orgId: uuid('org_id').primaryKey(),
  emailProvider: text('email_provider'),
  smsProvider: text('sms_provider'),
  emailFrom: text('email_from'),
  senderName: text('sender_name'),
  replyTo: text('reply_to'),
  postalAddress: text('postal_address'),
  quietStart: text('quiet_start').notNull().default('21:00'),
  quietEnd: text('quiet_end').notNull().default('08:00'),
  countryCode: text('country_code').notNull().default('1'),
  memberMessages: boolean('member_messages').notNull().default(false),
  emailReplyDomain: text('email_reply_domain'),
  updatedAt: tz('updated_at').notNull().defaultNow(),
});

export const messageTemplates = pgTable('message_templates', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  key: text('key'),
  name: text('name').notNull(),
  channel: anyChannel(),
  category: category(),
  subject: text('subject'),
  body: text('body').notNull(),
  enabled: boolean('enabled').notNull().default(true),
  createdAt,
  updatedAt: tz('updated_at').notNull().defaultNow(),
});

export const messages = pgTable('messages', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id'),
  personId: uuid('person_id'),
  /** Whom it is about, when it is for somebody else. */
  aboutPersonId: uuid('about_person_id'),
  userId: uuid('user_id'),
  channel: anyChannel(),
  category: category(),
  templateKey: text('template_key'),
  templateId: uuid('template_id'),
  recipient: text('recipient').notNull(),
  recipientName: text('recipient_name'),
  subject: text('subject'),
  bodyText: text('body_text').notNull(),
  bodyHtml: text('body_html'),
  sensitive: boolean('sensitive').notNull().default(false),
  urgent: boolean('urgent').notNull().default(false),
  status: text('status', {
    enum: ['queued', 'sending', 'sent', 'delivered', 'bounced', 'complained', 'failed', 'skipped', 'canceled'],
  })
    .notNull()
    .default('queued'),
  detail: text('detail'),
  idempotencyKey: text('idempotency_key').notNull(),
  requestHash: text('request_hash'),
  attempts: integer('attempts').notNull().default(0),
  sendAfter: tz('send_after').notNull().defaultNow(),
  claimedAt: tz('claimed_at'),
  provider: text('provider'),
  senderOrgId: uuid('sender_org_id'),
  providerMessageId: text('provider_message_id'),
  sentByUserId: uuid('sent_by_user_id'),
  broadcastId: uuid('broadcast_id'),
  automationId: uuid('automation_id'),
  automationRunId: uuid('automation_run_id'),
  pushKind: text('push_kind').$type<PushKind>(),
  pushLink: jsonb('push_link').$type<PushLink>(),
  relevantUntil: tz('relevant_until'),
  sparedBy: uuid('spared_by').array(),
  createdAt,
  sentAt: tz('sent_at'),
  finishedAt: tz('finished_at'),
});

export const pushDevices = pgTable('push_devices', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull(),
  sessionId: uuid('session_id').notNull(),
  service: text('service').notNull(),
  token: text('token').notNull(),
  platform: text('platform', { enum: ['ios', 'android', 'web'] }).notNull(),
  createdAt,
  refreshedAt: tz('refreshed_at').notNull().defaultNow(),
});

export const pushReceipts = pgTable('push_receipts', {
  service: text('service').notNull(),
  receiptId: text('receipt_id').notNull(),
  messageId: uuid('message_id').notNull(),
  deviceId: uuid('device_id'),
  sentAt: tz('sent_at').notNull(),
  checks: integer('checks').notNull().default(0),
  checkAt: tz('check_at').notNull(),
});

export const pushPreferences = pgTable('push_preferences', {
  orgId: uuid('org_id').notNull(),
  userId: uuid('user_id').notNull(),
  kind: text('kind').$type<PushKind>().notNull(),
  enabled: boolean('enabled').notNull(),
  updatedAt: tz('updated_at').notNull().defaultNow(),
});

export const messageSuppressions = pgTable('message_suppressions', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id'),
  channel: channel(),
  address: text('address').notNull(),
  reason: text('reason', { enum: ['bounce', 'complaint', 'stop', 'manual'] }).notNull(),
  createdAt,
});

/** Emails taken in are noted here too. */
export const inboundTexts = pgTable('inbound_texts', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id'),
  provider: text('provider').notNull(),
  providerMessageId: text('provider_message_id').notNull(),
  receivedAt: tz('received_at').notNull().defaultNow(),
});

export const conversations = pgTable('conversations', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  personId: uuid('person_id'),
  phone: text('phone'),
  status: text('status', { enum: ['open', 'done'] }).notNull().default('done'),
  assignedUserId: uuid('assigned_user_id'),
  lastMessageAt: tz('last_message_at'),
  unreadSince: tz('unread_since'),
  memberUnreadSince: tz('member_unread_since'),
  dropped: integer('dropped').notNull().default(0),
  replyToken: text('reply_token').notNull().default(sql`replace(gen_random_uuid()::text, '-', '')`),
  createdAt,
});

export const conversationMessages = pgTable('conversation_messages', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  conversationId: uuid('conversation_id').notNull(),
  fromGym: boolean('from_gym').notNull(),
  channel: text('channel', { enum: ['email', 'sms', 'app'] }).notNull(),
  subject: text('subject'),
  body: text('body').notNull(),
  address: text('address'),
  messageId: uuid('message_id'),
  authorUserId: uuid('author_user_id'),
  authorPersonId: uuid('author_person_id'),
  forGuardians: boolean('for_guardians').notNull().default(false),
  attachments: integer('attachments').notNull().default(0),
  note: text('note'),
  requestId: uuid('request_id'),
  requestHash: text('request_hash'),
  createdAt: tz('created_at').notNull().default(sql`clock_timestamp()`),
});

export const conversationNumbers = pgTable(
  'conversation_numbers',
  {
    orgId: uuid('org_id').notNull(),
    phone: text('phone').notNull(),
    personId: uuid('person_id').notNull(),
    byUserId: uuid('by_user_id'),
    createdAt,
  },
  (t) => [primaryKey({ columns: [t.orgId, t.phone] })],
);

export const inboxNotices = pgTable('inbox_notices', { orgId: uuid('org_id').notNull(), userId: uuid('user_id').notNull() }, (t) => [primaryKey({ columns: [t.orgId, t.userId] })]);

export const messageConsents = pgTable('message_consents', {
  id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
  orgId: uuid('org_id').notNull(),
  personId: uuid('person_id').notNull(),
  channel: channel(),
  category: category(),
  granted: boolean('granted').notNull(),
  source: text('source', { enum: ['signup', 'member', 'staff', 'unsubscribe_link', 'complaint', 'enquiry'] }).notNull(),
  byUserId: uuid('by_user_id'),
  messageId: uuid('message_id'),
  createdAt,
});

export const broadcasts = pgTable('broadcasts', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  requestId: uuid('request_id').notNull(),
  requestHash: text('request_hash'),
  name: text('name').notNull(),
  channel: channel(),
  subject: text('subject'),
  body: text('body').notNull(),
  filter: jsonb('filter').$type<z.infer<typeof api.AudienceFilter>>().notNull(),
  status: text('status', { enum: ['preparing', 'sending', 'canceled'] }).notNull().default('preparing'),
  cursorPersonId: uuid('cursor_person_id'),
  createdByUserId: uuid('created_by_user_id'),
  createdAt,
});

export const automations = pgTable('automations', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  name: text('name').notNull(),
  status: text('status', { enum: ['active', 'paused'] }).notNull().default('paused'),
  trigger: jsonb('trigger').$type<z.infer<typeof api.AutomationTrigger>>().notNull(),
  conditions: jsonb('conditions').$type<z.infer<typeof api.AutomationConditions>>().notNull(),
  steps: jsonb('steps').$type<Array<z.infer<typeof api.AutomationStep>>>().notNull(),
  activatedAt: tz('activated_at'),
  createdAt,
});

export const automationRuns = pgTable('automation_runs', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  automationId: uuid('automation_id').notNull(),
  personId: uuid('person_id').notNull(),
  triggerType: text('trigger_type').$type<z.infer<typeof api.AutomationTrigger>['type']>().notNull(),
  subscriptionId: uuid('subscription_id'),
  occurrenceKey: text('occurrence_key').notNull(),
  status: text('status', { enum: ['active', 'finished', 'stopped'] }).notNull().default('active'),
  detail: text('detail'),
  stepsDone: integer('steps_done').notNull().default(0),
  nextStepAt: tz('next_step_at'),
  startedAt: tz('started_at').notNull(),
  endedAt: tz('ended_at'),
});

// Check-in --------------------------------------------------------------------

const policy = (name: string) => text(name, { enum: ['block', 'warn', 'allow'] }).notNull();

export const checkinSettings = pgTable('checkin_settings', {
  orgId: uuid('org_id').primaryKey(),
  opensMinutesBefore: integer('opens_minutes_before').notNull(),
  waiverPolicy: policy('waiver_policy'),
  membershipPolicy: policy('membership_policy'),
  pastDuePolicy: policy('past_due_policy'),
  appCheckin: text('app_checkin', { enum: ['off', 'anywhere', 'gym_code', 'kiosk_code'] }).notNull(),
  kioskLookup: boolean('kiosk_lookup').notNull(),
  kioskOpenGym: boolean('kiosk_open_gym').notNull(),
  repeatMinutes: integer('repeat_minutes').notNull(),
});

export const locationCheckinSecrets = pgTable('location_checkin_secrets', {
  locationId: uuid('location_id').primaryKey(),
  orgId: uuid('org_id').notNull(),
  secret: text('secret').notNull(),
});

export const checkinCredentials = pgTable('checkin_credentials', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  personId: uuid('person_id').notNull(),
  kind: text('kind', { enum: ['qr', 'card_code', 'nfc'] }).notNull(),
  label: text('label'),
  secret: text('secret'),
  sessionId: uuid('session_id'),
  expiresAt: tz('expires_at'),
  lastStep: bigint('last_step', { mode: 'number' }),
  valueHash: text('value_hash'),
  createdByUserId: uuid('created_by_user_id'),
  createdAt,
  lastUsedAt: tz('last_used_at'),
  revokedAt: tz('revoked_at'),
});

export const kiosks = pgTable('kiosks', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  locationId: uuid('location_id').notNull(),
  name: text('name').notNull(),
  tokenHash: text('token_hash'),
  pairingCodeHash: text('pairing_code_hash'),
  pairingExpiresAt: tz('pairing_expires_at'),
  createdAt,
  lastSeenAt: tz('last_seen_at'),
  revokedAt: tz('revoked_at'),
});

export const kioskVisits = pgTable('kiosk_visits', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  kioskId: uuid('kiosk_id').notNull(),
  personId: uuid('person_id').notNull(),
  requestId: uuid('request_id').notNull(),
  requestHash: text('request_hash'),
  expiresAt: tz('expires_at').notNull(),
});


// Reporting -------------------------------------------------------------------

export const reportSummaries = pgTable(
  'report_summaries',
  {
    orgId: uuid('org_id').notNull(),
    userId: uuid('user_id').notNull(),
    frequency: text('frequency', { enum: ['weekly', 'monthly'] }).notNull(),
    coveredTo: date('covered_to', { mode: 'string' }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.userId] })],
);

// Training --------------------------------------------------------------------

const day = (name: string) => date(name, { mode: 'string' });
const loadUnit = (name: string) => text(name, { enum: LOAD_UNITS });
const scoring = () => text('scoring', { enum: SCORINGS }).notNull();

export const orgTrainingSettings = pgTable('org_training_settings', {
  orgId: uuid('org_id').primaryKey(),
  loadUnit: loadUnit('load_unit').notNull(),
  showOnLeaderboards: boolean('show_on_leaderboards').notNull().default(true),
  levelsFirst: boolean('levels_first').notNull().default(true),
  updatedAt: tz('updated_at').notNull().defaultNow(),
});

export const movements = pgTable('movements', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  name: text('name').notNull(),
  category: text('category', { enum: ['barbell', 'dumbbell_kettlebell', 'gymnastics', 'cardio', 'accessory'] }).notNull(),
  measure: text('measure', { enum: ['load', 'reps', 'distance', 'time', 'calories'] }).notNull(),
  description: text('description'),
  active: boolean('active').notNull().default(true),
  createdAt,
});

export const scalingLevels = pgTable('scaling_levels', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  name: text('name').notNull(),
  position: integer('position').notNull(),
  active: boolean('active').notNull().default(true),
  createdAt,
});

export const programs = pgTable('programs', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  name: text('name').notNull(),
  description: text('description'),
  locationId: uuid('location_id'),
  publishDaysBefore: integer('publish_days_before').notNull().default(1),
  publishTime: text('publish_time').notNull().default('20:00'),
  active: boolean('active').notNull().default(true),
  createdAt,
});

export const benchmarks = pgTable('benchmarks', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  name: text('name').notNull(),
  scoring: scoring(),
  createdAt,
});

export const workouts = pgTable('workouts', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  programId: uuid('program_id').notNull(),
  date: day('date').notNull(),
  title: text('title').notNull(),
  description: text('description'),
  coachNotes: text('coach_notes'),
  status: text('status', { enum: ['draft', 'published'] }).notNull().default('draft'),
  publishAt: tz('publish_at'),
  announcedAt: tz('announced_at'),
  createdAt,
  updatedAt: tz('updated_at').notNull().defaultNow(),
});

export const workoutParts = pgTable('workout_parts', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  workoutId: uuid('workout_id').notNull(),
  position: integer('position').notNull(),
  kind: text('kind', { enum: PART_KINDS }).notNull(),
  title: text('title').notNull(),
  description: text('description'),
  scoring: scoring(),
  timeCapSeconds: integer('time_cap_s'),
  repsPerRound: integer('reps_per_round'),
  movementId: uuid('movement_id'),
  benchmarkId: uuid('benchmark_id'),
  prescription: jsonb('prescription').$type<Array<z.infer<typeof api.PrescribedSets>>>().notNull(),
});

export const workoutPartLevels = pgTable(
  'workout_part_levels',
  {
    orgId: uuid('org_id').notNull(),
    partId: uuid('part_id').notNull(),
    levelId: uuid('level_id').notNull(),
    description: text('description'),
  },
  (t) => [primaryKey({ columns: [t.partId, t.levelId] })],
);

export const results = pgTable('results', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  partId: uuid('part_id').notNull(),
  personId: uuid('person_id').notNull(),
  requestId: uuid('request_id').notNull(),
  scoring: scoring(),
  levelId: uuid('level_id'),
  sessionId: uuid('session_id'),
  timeMs: integer('time_ms'),
  repsLeft: integer('reps_left'),
  rounds: integer('rounds'),
  reps: integer('reps'),
  distanceMm: bigint('distance_mm', { mode: 'number' }),
  distanceUnit: text('distance_unit', { enum: DISTANCE_UNITS }),
  calories: integer('calories'),
  passed: boolean('passed'),
  note: text('note'),
  private: boolean('private').notNull().default(false),
  loggedBy: uuid('logged_by'),
  createdAt,
  updatedAt: tz('updated_at').notNull().defaultNow(),
});

export const resultSets = pgTable(
  'result_sets',
  {
    orgId: uuid('org_id').notNull(),
    resultId: uuid('result_id').notNull(),
    position: integer('position').notNull(),
    reps: integer('reps').notNull(),
    grams: integer('grams').notNull(),
    unit: loadUnit('unit').notNull(),
  },
  (t) => [primaryKey({ columns: [t.resultId, t.position] })],
);

export const manualLifts = pgTable('manual_lifts', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  personId: uuid('person_id').notNull(),
  requestId: uuid('request_id').notNull(),
  movementId: uuid('movement_id').notNull(),
  reps: integer('reps').notNull(),
  grams: integer('grams').notNull(),
  unit: loadUnit('unit').notNull(),
  performedOn: day('performed_on').notNull(),
  createdAt,
});

export const trainingPreferences = pgTable(
  'training_preferences',
  {
    orgId: uuid('org_id').notNull(),
    personId: uuid('person_id').notNull(),
    loadUnit: loadUnit('load_unit'),
    showOnLeaderboards: boolean('show_on_leaderboards'),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.personId] })],
);

export const divisions = pgTable('divisions', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  name: text('name').notNull(),
  position: integer('position').notNull(),
  createdAt,
});

export const personDivisions = pgTable(
  'person_divisions',
  {
    orgId: uuid('org_id').notNull(),
    personId: uuid('person_id').notNull(),
    divisionId: uuid('division_id').notNull(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.personId, t.divisionId] })],
);

// Coaches ---------------------------------------------------------------------

export const coachProfiles = pgTable(
  'coach_profiles',
  {
    orgId: uuid('org_id').notNull(),
    userId: uuid('user_id').notNull(),
    name: text('name').notNull(),
    photoUrl: text('photo_url'),
    bio: text('bio'),
    active: boolean('active').notNull().default(true),
    allClassTypes: boolean('all_class_types').notNull().default(true),
    createdAt,
  },
  (t) => [primaryKey({ columns: [t.orgId, t.userId] })],
);

export const coachClassTypes = pgTable(
  'coach_class_types',
  { orgId: uuid('org_id').notNull(), userId: uuid('user_id').notNull(), classTypeId: uuid('class_type_id').notNull() },
  (t) => [primaryKey({ columns: [t.orgId, t.userId, t.classTypeId] })],
);

export const coachQualifications = pgTable('coach_qualifications', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  userId: uuid('user_id').notNull(),
  name: text('name').notNull(),
  classTypeId: uuid('class_type_id'),
  expiresOn: date('expires_on', { mode: 'string' }),
});

export const coachNotes = pgTable(
  'coach_notes',
  { orgId: uuid('org_id').notNull(), userId: uuid('user_id').notNull(), notes: text('notes').notNull(), updatedAt: tz('updated_at').notNull().defaultNow() },
  (t) => [primaryKey({ columns: [t.orgId, t.userId] })],
);

export const coachWeeklyHours = pgTable(
  'coach_weekly_hours',
  {
    orgId: uuid('org_id').notNull(),
    userId: uuid('user_id').notNull(),
    locationId: uuid('location_id').notNull(),
    weekday: smallint('weekday').notNull(),
    startTime: text('start_time').notNull(),
    endTime: text('end_time').notNull(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.userId, t.locationId, t.weekday, t.startTime] })],
);

export const coachDateHours = pgTable(
  'coach_date_hours',
  {
    orgId: uuid('org_id').notNull(),
    userId: uuid('user_id').notNull(),
    locationId: uuid('location_id').notNull(),
    date: date('date', { mode: 'string' }).notNull(),
    ranges: jsonb('ranges').$type<Array<{ startTime: string; endTime: string }>>().notNull(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.userId, t.locationId, t.date] })],
);

export const coachTimeOff = pgTable('coach_time_off', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  userId: uuid('user_id').notNull(),
  startsOn: date('starts_on', { mode: 'string' }).notNull(),
  endsOn: date('ends_on', { mode: 'string' }).notNull(),
  startTime: text('start_time'),
  endTime: text('end_time'),
  reason: text('reason'),
  status: text('status', { enum: ['requested', 'approved', 'declined', 'canceled'] }).notNull().default('requested'),
  decisionNote: text('decision_note'),
  decidedBy: uuid('decided_by'),
  decidedAt: tz('decided_at'),
  requestId: uuid('request_id').notNull(),
  createdAt,
});

export const classSeriesAssistants = pgTable(
  'class_series_assistants',
  { orgId: uuid('org_id').notNull(), seriesId: uuid('series_id').notNull(), userId: uuid('user_id').notNull() },
  (t) => [primaryKey({ columns: [t.seriesId, t.userId] })],
);

export const classSessionAssistants = pgTable(
  'class_session_assistants',
  { orgId: uuid('org_id').notNull(), sessionId: uuid('session_id').notNull(), userId: uuid('user_id').notNull() },
  (t) => [primaryKey({ columns: [t.sessionId, t.userId] })],
);

const coachRole = (name: string) => text(name, { enum: ['lead', 'assistant'] });

export const coverRequests = pgTable('cover_requests', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  sessionId: uuid('session_id').notNull(),
  userId: uuid('user_id').notNull(),
  role: coachRole('role').notNull(),
  requestedBy: uuid('requested_by'),
  note: text('note'),
  status: text('status', { enum: ['open', 'filled', 'canceled', 'expired'] }).notNull().default('open'),
  respondBy: tz('respond_by').notNull(),
  escalatedAt: tz('escalated_at'),
  acceptedBy: uuid('accepted_by'),
  closedAt: tz('closed_at'),
  requestId: uuid('request_id').notNull(),
  requestHash: text('request_hash'),
  createdAt,
});

export const coverInvitations = pgTable(
  'cover_invitations',
  {
    orgId: uuid('org_id').notNull(),
    coverId: uuid('cover_id').notNull(),
    userId: uuid('user_id').notNull(),
    answer: text('answer', { enum: ['accepted', 'declined'] }),
    answeredAt: tz('answered_at'),
  },
  (t) => [primaryKey({ columns: [t.coverId, t.userId] })],
);

export const coachCalendarFeeds = pgTable(
  'coach_calendar_feeds',
  { orgId: uuid('org_id').notNull(), userId: uuid('user_id').notNull(), tokenHash: text('token_hash').notNull(), createdAt },
  (t) => [primaryKey({ columns: [t.orgId, t.userId] })],
);

const payRole = (name: string) => text(name, { enum: ['lead', 'assistant', 'appointment'] });
const payBasis = (name: string) => text(name, { enum: ['class', 'hour', 'head'] });

export const coachPayRates = pgTable('coach_pay_rates', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  userId: uuid('user_id').notNull(),
  role: payRole('role').notNull(),
  basis: payBasis('basis').notNull(),
  amount: integer('amount').notNull(),
  effectiveFrom: date('effective_from', { mode: 'string' }).notNull(),
  createdBy: uuid('created_by'),
  createdAt,
});

export const payPeriods = pgTable('pay_periods', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  startsOn: date('starts_on', { mode: 'string' }).notNull(),
  endsOn: date('ends_on', { mode: 'string' }).notNull(),
  currency: char('currency', { length: 3 }).notNull(),
  closedAt: tz('closed_at'),
  closedBy: uuid('closed_by'),
  createdAt,
});

export const payLines = pgTable('pay_lines', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  periodId: uuid('period_id').notNull(),
  userId: uuid('user_id').notNull(),
  coachName: text('coach_name').notNull(),
  sessionId: uuid('session_id').notNull(),
  className: text('class_name').notNull(),
  location: text('location').notNull(),
  timezone: text('timezone').notNull(),
  startsAt: tz('starts_at').notNull(),
  role: payRole('role').notNull(),
  minutes: integer('minutes').notNull(),
  attended: integer('attended').notNull(),
  basis: payBasis('basis'),
  rate: integer('rate'),
  amount: bigint('amount', { mode: 'number' }),
});

export const payCorrections = pgTable('pay_corrections', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  periodId: uuid('period_id').notNull(),
  userId: uuid('user_id').notNull(),
  coachName: text('coach_name').notNull(),
  minutes: integer('minutes').notNull().default(0),
  amount: integer('amount').notNull().default(0),
  reason: text('reason').notNull(),
  createdBy: uuid('created_by'),
  requestId: uuid('request_id').notNull(),
  createdAt,
});

// Leads -----------------------------------------------------------------------

export const personActivities = pgTable('person_activities', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  personId: uuid('person_id').notNull(),
  kind: text('kind', { enum: ['note', 'call', 'enquiry', 'stage', 'converted'] }).notNull(),
  body: text('body'),
  data: jsonb('data').$type<Record<string, unknown>>(),
  byUserId: uuid('by_user_id'),
  requestId: uuid('request_id'),
  requestHash: text('request_hash'),
  createdAt,
});

const fieldMode = (name: string) => text(name, { enum: ['off', 'optional', 'required'] }).notNull();

export const leadSettings = pgTable('lead_settings', {
  orgId: uuid('org_id').primaryKey(),
  formEnabled: boolean('form_enabled').notNull(),
  phoneField: fieldMode('phone_field'),
  messageField: fieldMode('message_field'),
  embedOrigins: text('embed_origins').array().notNull(),
  notifyUserIds: uuid('notify_user_ids').array().notNull(),
  formSecret: text('form_secret').notNull(),
});

export const trials = pgTable(
  'trials',
  {
    orgId: uuid('org_id').notNull(),
    personId: uuid('person_id').notNull(),
    emailKey: text('email_key'),
    createdAt,
  },
  (t) => [primaryKey({ columns: [t.orgId, t.personId] })],
);

export const trialLinks = pgTable('trial_links', {
  tokenHash: text('token_hash').primaryKey(),
  orgId: uuid('org_id').notNull(),
  personId: uuid('person_id').notNull(),
  email: text('email'),
  createdAt,
  expiresAt: tz('expires_at').notNull(),
});

// Retail -----------------------------------------------------------------------

export const productCategories = pgTable('product_categories', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  name: text('name').notNull(),
  createdAt,
});

export const products = pgTable('products', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  categoryId: uuid('category_id'),
  name: text('name').notNull(),
  description: text('description'),
  currency: char('currency', { length: 3 }).notNull(),
  trackStock: boolean('track_stock').notNull().default(true),
  allowOversell: boolean('allow_oversell').notNull().default(false),
  active: boolean('active').notNull().default(true),
  createdAt,
});

export const productVariants = pgTable('product_variants', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  productId: uuid('product_id').notNull(),
  position: integer('position').notNull(),
  size: text('size'),
  color: text('color'),
  sku: text('sku'),
  barcode: text('barcode'),
  priceAmount: integer('price_amount').notNull(),
  taxRateId: uuid('tax_rate_id'),
  lowStockThreshold: integer('low_stock_threshold'),
  costAmount: integer('cost_amount'),
  active: boolean('active').notNull().default(true),
  createdAt,
});

export const cardReaders = pgTable('card_readers', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  locationId: uuid('location_id').notNull(),
  provider: text('provider').notNull(),
  providerReaderId: text('provider_reader_id').notNull(),
  label: text('label').notNull(),
  createdAt,
});

export const sales = pgTable('sales', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  locationId: uuid('location_id').notNull(),
  invoiceId: uuid('invoice_id').notNull(),
  requestId: uuid('request_id').notNull(),
  requestHash: text('request_hash'),
  soldByUserId: uuid('sold_by_user_id'),
  createdAt,
});

export const saleReturns = pgTable('sale_returns', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  saleId: uuid('sale_id').notNull(),
  requestId: uuid('request_id').notNull(),
  refundId: uuid('refund_id'),
  reason: text('reason'),
  returnedByUserId: uuid('returned_by_user_id'),
  createdAt,
});

export const saleReturnLines = pgTable(
  'sale_return_lines',
  {
    orgId: uuid('org_id').notNull(),
    returnId: uuid('return_id').notNull(),
    invoiceLineId: uuid('invoice_line_id').notNull(),
    quantity: integer('quantity').notNull(),
    restocked: boolean('restocked').notNull(),
  },
  (t) => [primaryKey({ columns: [t.returnId, t.invoiceLineId] })],
);

export const stocktakes = pgTable('stocktakes', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  locationId: uuid('location_id').notNull(),
  status: text('status', { enum: ['open', 'finished', 'canceled'] }).notNull().default('open'),
  startedByUserId: uuid('started_by_user_id'),
  finishedByUserId: uuid('finished_by_user_id'),
  createdAt,
  finishedAt: tz('finished_at'),
});

export const stocktakeCounts = pgTable(
  'stocktake_counts',
  {
    orgId: uuid('org_id').notNull(),
    stocktakeId: uuid('stocktake_id').notNull(),
    variantId: uuid('variant_id').notNull(),
    counted: integer('counted').notNull(),
    expected: integer('expected').notNull(),
    countedByUserId: uuid('counted_by_user_id'),
    countedAt: tz('counted_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.stocktakeId, t.variantId] })],
);

export const stockMovements = pgTable('stock_movements', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  variantId: uuid('variant_id').notNull(),
  locationId: uuid('location_id').notNull(),
  kind: text('kind', { enum: ['received', 'sold', 'returned', 'adjusted', 'transferred'] }).notNull(),
  quantity: integer('quantity').notNull(),
  reason: text('reason'),
  saleId: uuid('sale_id'),
  stocktakeId: uuid('stocktake_id'),
  requestId: uuid('request_id'),
  byUserId: uuid('by_user_id'),
  source: text('source'),
  externalId: text('external_id'),
  createdAt,
});

// Products and stock kept alike with an outside till ----------------------------

const moment = (name: string) => timestamp(name, { withTimezone: true });

export const commerceConnections = pgTable('commerce_connections', {
  orgId: uuid('org_id').primaryKey(),
  provider: text('provider').notNull(),
  owner: text('owner', { enum: ['openjim', 'outside'] }).notNull(),
  accountId: text('account_id').notNull(),
  settingsId: uuid('settings_id').notNull().defaultRandom(),
  catalogueDueAt: moment('catalogue_due_at').defaultNow(),
  stockDueAt: moment('stock_due_at').defaultNow(),
  syncingUntil: moment('syncing_until'),
  failedAttempts: integer('failed_attempts').notNull().default(0),
  catalogueCheckedAt: moment('catalogue_checked_at'),
  lastSyncedAt: moment('last_synced_at'),
  salesSeenUntil: moment('sales_seen_until'),
  connectedByUserId: uuid('connected_by_user_id'),
  createdAt,
});

export const commerceLocations = pgTable(
  'commerce_locations',
  {
    orgId: uuid('org_id').notNull(),
    locationId: uuid('location_id').notNull(),
    externalId: text('external_id').notNull(),
    externalName: text('external_name').notNull(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.locationId] })],
);

export const commerceLinks = pgTable('commerce_links', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  state: text('state', { enum: ['linked', 'create', 'excluded'] }).notNull(),
  productId: uuid('product_id'),
  externalId: text('external_id'),
  name: text('name').notNull(),
  agreed: jsonb('agreed'),
  createdAt,
});

export const commerceVariants = pgTable(
  'commerce_variants',
  {
    orgId: uuid('org_id').notNull(),
    linkId: uuid('link_id').notNull(),
    variantId: uuid('variant_id').notNull(),
    externalId: text('external_id').notNull(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.variantId] })],
);

export const commerceStock = pgTable(
  'commerce_stock',
  {
    orgId: uuid('org_id').notNull(),
    variantId: uuid('variant_id').notNull(),
    locationId: uuid('location_id').notNull(),
    agreed: integer('agreed').notNull(),
    revision: integer('revision').notNull().default(1),
    seenAt: moment('seen_at'),
    salesAfter: moment('sales_after').notNull(),
    sending: integer('sending'),
    sendingAs: text('sending_as', { enum: ['sold', 'returned', 'corrected'] }),
    sendingKey: uuid('sending_key'),
    sendingSince: moment('sending_since'),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.variantId, t.locationId] })],
);

export const commerceLog = pgTable('commerce_log', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  scope: text('scope', { enum: ['connection', 'catalogue', 'stock'] }).notNull(),
  message: text('message').notNull(),
  subject: text('subject'),
  productId: uuid('product_id'),
  externalId: text('external_id'),
  problemKey: text('problem_key'),
  actions: text('actions', { enum: ['link', 'create', 'exclude'] }).array().notNull().default([]),
  candidates: jsonb('candidates').$type<{ id: string; name: string }[]>().notNull().default([]),
  createdAt,
  resolvedAt: moment('resolved_at'),
  resolvedByUserId: uuid('resolved_by_user_id'),
});

// Appointments -----------------------------------------------------------------

export const appointmentTypes = pgTable('appointment_types', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  name: text('name').notNull(),
  description: text('description'),
  durationMinutes: integer('duration_minutes').notNull(),
  capacity: integer('capacity').notNull(),
  bufferBeforeMinutes: integer('buffer_before_minutes').notNull(),
  bufferAfterMinutes: integer('buffer_after_minutes').notNull(),
  startEveryMinutes: integer('start_every_minutes').notNull(),
  priceAmount: integer('price_amount'),
  currency: char('currency', { length: 3 }).notNull(),
  taxRateId: uuid('tax_rate_id'),
  coachUserIds: uuid('coach_user_ids').array(),
  locationIds: uuid('location_ids').array(),
  public: boolean('public').notNull(),
  minNoticeMinutes: integer('min_notice_minutes').notNull(),
  bookingHorizonDays: integer('booking_horizon_days').notNull(),
  cancelCutoffMinutes: integer('cancel_cutoff_minutes').notNull(),
  lateCancelForfeits: boolean('late_cancel_forfeits').notNull(),
  lateCancelFeeAmount: integer('late_cancel_fee_amount').notNull(),
  noShowForfeits: boolean('no_show_forfeits').notNull(),
  noShowFeeAmount: integer('no_show_fee_amount').notNull(),
  active: boolean('active').notNull().default(true),
  createdAt,
});

export const appointments = pgTable('appointments', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  typeId: uuid('type_id').notNull(),
  locationId: uuid('location_id').notNull(),
  coachUserId: uuid('coach_user_id').notNull(),
  startsAt: tz('starts_at').notNull(),
  endsAt: tz('ends_at').notNull(),
  blockedFrom: tz('blocked_from').notNull(),
  blockedTo: tz('blocked_to').notNull(),
  capacity: integer('capacity').notNull(),
  status: text('status', { enum: ['scheduled', 'canceled'] }).notNull().default('scheduled'),
  createdAt,
});

export const appointmentBookings = pgTable('appointment_bookings', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  appointmentId: uuid('appointment_id').notNull(),
  personId: uuid('person_id').notNull(),
  status: text('status', { enum: ['booked', 'completed', 'canceled', 'no_show'] }).notNull().default('booked'),
  late: boolean('late').notNull().default(false),
  subscriptionId: uuid('subscription_id'),
  creditHeld: boolean('credit_held').notNull().default(false),
  invoiceId: uuid('invoice_id'),
  feeInvoiceId: uuid('fee_invoice_id'),
  paymentMethodId: uuid('payment_method_id'),
  awaitingPayment: boolean('awaiting_payment').notNull().default(false),
  refundDue: boolean('refund_due').notNull().default(false),
  guestToken: text('guest_token'),
  requestId: uuid('request_id').notNull(),
  requestHash: text('request_hash'),
  bookedByUserId: uuid('booked_by_user_id'),
  createdAt,
  canceledAt: tz('canceled_at'),
  seriesId: uuid('series_id'),
  payWith: text('pay_with', { enum: ['plan', 'method', 'later'] }),
});

export const appointmentSeries = pgTable('appointment_series', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  personId: uuid('person_id').notNull(),
  everyWeeks: integer('every_weeks').notNull(),
  priceAmount: integer('price_amount'),
  requestId: uuid('request_id').notNull(),
  requestHash: text('request_hash'),
  bookedByUserId: uuid('booked_by_user_id'),
  createdAt,
});

export const clientNotes = pgTable('client_notes', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  personId: uuid('person_id').notNull(),
  authorUserId: uuid('author_user_id').notNull(),
  body: text('body').notNull(),
  requestId: uuid('request_id').notNull(),
  requestHash: text('request_hash'),
  createdAt,
  updatedAt: tz('updated_at').notNull().defaultNow(),
});
