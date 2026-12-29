import { z } from 'zod';
import { keysOf } from './keys.js';
import { InviteEmail, Person, PublicOrg } from './people.js';
import { brandColor, credentialFields, currency, hexColor, id, isoDate } from './primitives.js';
import { METRICS, REPORT_KEYS, REPORT_PERIODS } from './reports.js';

export * from './account.js';
export * from './appointments.js';
export * from './billing.js';
export * from './coaches.js';
export * from './commerce.js';
export * from './families.js';
export * from './inbox.js';
export * from './leads.js';
export * from './messaging.js';
export * from './people.js';
export * from './retail.js';
export * from './schedule.js';
export * from './workouts.js';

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
  brandColor,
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
  brandColor,
});

export const OrgMember = z.object({ user: User, roleId: id });

export const Registration = z.object({ open: z.boolean() });

export const RegisterBody = z.object({
  email: z.email().max(254),
  password: z.string().min(10).max(200),
  name: z.string().min(1).max(120),
  orgName: z.string().min(1).max(120),
  defaultCurrency: currency.default('USD'),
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

export const UpdateOrgBody = z.object({
  name: z.string().min(1).max(120).optional(),
  /** Null goes back to the default color. */
  brandColor: hexColor.nullable().optional(),
});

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
  credentialFields: credentialFields,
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


// Reports ---------------------------------------------------------------------

export const DateRange = z.object({ from: isoDate, to: isoDate });
export const ReportBucket = z.enum(['day', 'week', 'month']);

export const ReportQuery = z.object({
  period: z.enum(keysOf(REPORT_PERIODS)).optional(),
  /** Instead of a period: calendar dates, both included. */
  from: isoDate.optional(),
  to: isoDate.optional(),
  /** What one row of a report over time covers; chosen by the length of the period when left out. Weeks start on Monday. */
  bucket: ReportBucket.optional(),
  /** Only for reports that can be split by location. */
  locationId: id.optional(),
});

const ReportUnit = z.enum(['text', 'date', 'money', 'count', 'decimal', 'percent']);
/** Money is in minor units of the row's currency, a percentage is a fraction of 1. Null = there is nothing to divide by, or it does not apply. */
const ReportValue = z.union([z.string(), z.number(), z.null()]);

export const ReportTile = z.object({
  metric: z.enum(keysOf(METRICS)),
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
