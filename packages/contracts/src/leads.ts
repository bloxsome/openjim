import { z } from 'zod';

const id = z.uuid();
const isoDate = z.iso.date();
const isoDateTime = z.iso.datetime();
const NamedRef = z.object({ id, name: z.string() });

// Pipeline --------------------------------------------------------------------

/** What staff can set. */
export const OpenLeadStage = z.enum(['new', 'contacted', 'trial_booked', 'lost']);
/** `won` is not set by hand: it means the lead has become a member. */
export const LeadStage = z.enum([...OpenLeadStage.options, 'won']);

export const LeadCampaign = z.object({
  medium: z.string().optional(),
  campaign: z.string().optional(),
  term: z.string().optional(),
  content: z.string().optional(),
  /** The page they came from, without its query. */
  referrer: z.string().optional(),
});

export const Lead = z.object({
  /** The person's id. */
  id,
  firstName: z.string(),
  lastName: z.string(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  status: z.enum(['lead', 'active', 'inactive']),
  /** Null for someone who is not a lead and never was. */
  stage: LeadStage.nullable(),
  source: z.string().nullable(),
  campaign: LeadCampaign.nullable(),
  owner: NamedRef.nullable(),
  lostReason: z.string().nullable(),
  followUpOn: isoDate.nullable(),
  createdAt: isoDateTime,
  convertedAt: isoDateTime.nullable(),
  /** The latest enquiry through the public form. */
  enquiry: z.object({ at: isoDateTime, message: z.string().nullable() }).nullable(),
  /** The latest class booked with the free trial. */
  trial: z
    .object({
      sessionId: id,
      name: z.string(),
      startsAt: isoDateTime,
      timezone: z.string(),
      status: z.enum(['booked', 'waitlisted', 'canceled']),
      checkedIn: z.boolean(),
    })
    .nullable(),
  /** Others with the same phone number: perhaps the same person under another email address. */
  samePhone: z.array(NamedRef),
});

const leadFilter = {
  source: z.string().max(60).optional(),
  /** A staff member, or `none` for leads nobody has taken. */
  ownerId: z.union([id, z.literal('none')]).optional(),
};
export const LeadSummaryQuery = z.object(leadFilter);
export const ListLeadsQuery = z.object({
  ...leadFilter,
  /** Without one: every open lead (new, contacted and trial booked). */
  stage: LeadStage.optional(),
  /** Only follow-ups due today or earlier, whatever the stage. */
  due: z.enum(['true']).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export const LeadSummary = z.object({
  /** The date at the gym. */
  today: isoDate,
  stages: z.object({ new: z.number().int(), contacted: z.number().int(), trial_booked: z.number().int(), lost: z.number().int(), won: z.number().int() }),
  due: z.number().int(),
  sources: z.array(z.string()),
});

export const UpdateLeadBody = z
  .object({
    stage: OpenLeadStage,
    lostReason: z.string().trim().max(200).nullable(),
    source: z.string().trim().min(1).max(60).nullable(),
    ownerUserId: id.nullable(),
    followUpOn: isoDate.nullable(),
  })
  .partial();

export const LogActivityBody = z.object({
  /** Made up by the client; sending the same id twice logs one entry. */
  requestId: id,
  kind: z.enum(['note', 'call']),
  body: z.string().trim().min(1).max(5000),
  /** The next follow-up; null when none is needed. Left out: unchanged. */
  followUpOn: isoDate.nullable().optional(),
});

export const TimelineEntry = z.object({
  id: z.string(),
  kind: z.enum(['note', 'call', 'enquiry', 'stage', 'converted', 'message', 'booking', 'checkin']),
  at: isoDateTime,
  /** The staff member who did it. */
  by: z.string().nullable(),
  /** What was written: a note, or the message of an enquiry. */
  body: z.string().nullable(),
  /** Exactly what was typed into the public form, which nobody has checked. */
  enquiry: z
    .object({ name: z.string(), email: z.string(), phone: z.string().nullable(), marketingOptIn: z.boolean(), source: z.string().nullable() })
    .nullable(),
  stage: z.object({ from: z.string(), to: z.string(), reason: z.string().nullable() }).nullable(),
  message: z.object({ channel: z.enum(['email', 'sms']), subject: z.string().nullable(), status: z.string() }).nullable(),
  /** The class of a booking or check-in; null for an open-gym visit. */
  session: z.object({ id, name: z.string(), startsAt: isoDateTime, timezone: z.string(), status: z.string().nullable(), trial: z.boolean() }).nullable(),
});

// Settings --------------------------------------------------------------------

const FieldMode = z.enum(['off', 'optional', 'required']);

const TrialRules = z.object({
  /** How many classes a trial has. */
  classes: z.number().int().min(1).max(20),
  /** How many days it lasts from the first booking. */
  days: z.number().int().min(1).max(90),
  /** Null = any class. */
  classTypeIds: z.array(id).min(1, 'Choose at least one class type, or allow every class').max(100).nullable(),
});

export const LeadSettings = z.object({
  /** Whether the public enquiry form is open. */
  formEnabled: z.boolean(),
  phoneField: FieldMode,
  messageField: FieldMode,
  /** Websites that may show the form in a frame or send enquiries from their own form. */
  embedOrigins: z.array(z.string()),
  /** Staff who get an email about every enquiry. */
  notifyUserIds: z.array(id),
  /** Null = no free trials. */
  trial: TrialRules.nullable(),
});
export const UpdateLeadSettingsBody = z
  .object({
    formEnabled: z.boolean(),
    phoneField: FieldMode,
    messageField: FieldMode,
    embedOrigins: z.array(z.string().trim().min(1).max(200)).max(10),
    notifyUserIds: z.array(id).max(20),
    trial: TrialRules.nullable(),
  })
  .partial();

// Public form -----------------------------------------------------------------

export const EnquiryForm = z.object({
  gym: z.object({ name: z.string(), slug: z.string() }),
  phone: FieldMode,
  message: FieldMode,
  /** Whether new leads are sent a link to book a free trial. */
  trial: z.boolean(),
  /** Websites that may show the form in a frame. */
  embedOrigins: z.array(z.string()),
  /** Goes back with the enquiry. Good for one enquiry, from `minSeconds` after it was issued and for a day. */
  token: z.string(),
  minSeconds: z.number().int(),
});

/** Names end up in the greeting of emails, so nothing that a mail app would turn into a link. */
const personName = z
  .string()
  .trim()
  .min(1)
  .max(60)
  .regex(/^[\p{L}\p{M}'’. -]+$/u, 'Use letters only')
  .refine((name) => !/\.\S/.test(name), 'Use letters only');
const urlPart = z.string().max(500).optional();

export const EnquiryBody = z.object({
  token: z.string().min(1).max(200),
  firstName: personName,
  lastName: personName,
  email: z.email().max(254),
  phone: z.string().trim().max(40).optional(),
  message: z.string().trim().max(2000).optional(),
  marketingOptIn: z.boolean().optional(),
  /** From the address of the page: utm_source, utm_medium and so on. */
  source: urlPart,
  medium: urlPart,
  campaign: urlPart,
  term: urlPart,
  content: urlPart,
  referrer: z.string().max(2000).optional(),
  /** Hidden from people. Whatever fills it in is not one. */
  website: z.string().max(2000).optional(),
});
/** The same whoever wrote: it does not tell whether the gym knew them. */
export const EnquiryReceived = z.object({ received: z.literal(true) });

// Free trials -----------------------------------------------------------------

export const TrialSession = z.object({
  id,
  name: z.string(),
  classType: z.string().nullable(),
  startsAt: isoDateTime,
  endsAt: isoDateTime,
  location: z.string(),
  timezone: z.string(),
});

export const Trial = z.object({
  gym: z.object({ name: z.string(), slug: z.string(), timezone: z.string() }),
  firstName: z.string(),
  /** Why no class can be booked with a trial, if none can. */
  refusal: z.object({ reason: z.enum(['trial_off', 'trial_member', 'trial_used', 'trial_ended']), message: z.string() }).nullable(),
  /** Classes left to book. */
  classesLeft: z.number().int(),
  /** Set once the first class has been booked. */
  endsAt: isoDateTime.nullable(),
  /** Required documents they have not signed. */
  documents: z.array(z.object({ id, name: z.string(), version: z.number().int(), body: z.string() })),
  bookings: z.array(z.object({ reservationId: id, checkedIn: z.boolean(), session: TrialSession })),
  /** Classes with a free place that the trial covers, soonest first. */
  sessions: z.array(TrialSession),
});

export const StaffBookTrialBody = z.object({
  sessionId: id,
  /** Book although required documents are unsigned; they are asked for again at check-in. */
  signLater: z.boolean().default(false),
});
export const TrialLinkIssued = z.object({ url: z.string(), emailed: z.object({ sent: z.boolean(), detail: z.string().nullable() }) });

const trialToken = z.string().min(1).max(200);
export const TrialLinkBody = z.object({ token: trialToken });
export const BookTrialBody = z.object({ token: trialToken, sessionId: id });
export const CancelTrialBody = z.object({ token: trialToken, reservationId: id });
export const SignTrialBody = z.object({ token: trialToken, documentId: id, version: z.number().int().min(1), signedName: z.string().trim().min(2).max(160) });
