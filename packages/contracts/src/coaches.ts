import { z } from 'zod';
import { NamedRef, id, isoDate, isoDateTime, localTime, minorUnits } from './primitives.js';
import { ClassSession, CoachIssue, CoachRole, RosterEntry, StaffClassSession } from './schedule.js';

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
