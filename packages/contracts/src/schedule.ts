import { z } from 'zod';
import { brandColor, id, isoDate, isoDateTime, localTime, NamedRef } from './primitives.js';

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


// Scheduling ----------------------------------------------------------------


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
  brandColor,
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
