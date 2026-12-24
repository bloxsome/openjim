import { z } from 'zod';

const id = z.uuid();
const isoDateTime = z.iso.datetime({ offset: true });
const minorUnits = z.number().int().min(0).max(100_000_000);
const Named = z.object({ id, name: z.string() });

// Types -----------------------------------------------------------------------

/** Minutes between the times offered, counted on the clock at the location. */
const startEveryMinutes = z.union([z.literal(15), z.literal(30), z.literal(60)]);

const typeFields = {
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(1000).nullable(),
  durationMinutes: z.number().int().min(5).max(480),
  /** How many people share one appointment. With more than one, others can join a time that is already booked. */
  capacity: z.number().int().min(1).max(20),
  /** Time kept free on the coach's calendar around each appointment. */
  bufferBeforeMinutes: z.number().int().min(0).max(120),
  bufferAfterMinutes: z.number().int().min(0).max(120),
  startEveryMinutes,
  /** The listed price per person. Null: only bookable with a membership or pack that covers it. Zero: free. */
  priceAmount: minorUnits.nullable(),
  taxRateId: id.nullable(),
  /** Null: every active coach, including future ones. */
  coachUserIds: z.array(id).min(1, 'Choose at least one coach, or every coach').max(100).nullable(),
  locationIds: z.array(id).min(1, 'Choose at least one location, or every location').max(100).nullable(),
  /** Can be booked from the gym's booking link by someone without an account, who becomes a lead. */
  public: z.boolean(),
  minNoticeMinutes: z.number().int().min(0).max(20_160),
  bookingHorizonDays: z.number().int().min(1).max(180),
  /** Canceling later than this before the start is late. */
  cancelCutoffMinutes: z.number().int().min(0).max(20_160),
  /** Whether someone who cancels late, or does not come, loses the credit or payment, and what they are charged on top. */
  lateCancelForfeits: z.boolean(),
  lateCancelFeeAmount: minorUnits,
  noShowForfeits: z.boolean(),
  noShowFeeAmount: minorUnits,
};

export const AppointmentType = z.object({ ...typeFields, startEveryMinutes: z.number().int(), id, currency: z.string(), /** What one costs, tax included. */ totalAmount: z.number().int().nullable(), active: z.boolean() });
export const CreateAppointmentTypeBody = z.object({
  ...typeFields,
  description: typeFields.description.default(null),
  capacity: typeFields.capacity.default(1),
  bufferBeforeMinutes: typeFields.bufferBeforeMinutes.default(0),
  bufferAfterMinutes: typeFields.bufferAfterMinutes.default(0),
  startEveryMinutes: startEveryMinutes.default(30),
  taxRateId: typeFields.taxRateId.default(null),
  coachUserIds: typeFields.coachUserIds.default(null),
  locationIds: typeFields.locationIds.default(null),
  public: z.boolean().default(false),
  minNoticeMinutes: typeFields.minNoticeMinutes.default(120),
  bookingHorizonDays: typeFields.bookingHorizonDays.default(28),
  cancelCutoffMinutes: typeFields.cancelCutoffMinutes.default(1440),
  lateCancelForfeits: z.boolean().default(true),
  lateCancelFeeAmount: minorUnits.default(0),
  noShowForfeits: z.boolean().default(true),
  noShowFeeAmount: minorUnits.default(0),
});
/** Appointments already on the calendar keep their length and buffers. The rules for canceling and not coming apply to them as well. */
export const UpdateAppointmentTypeBody = z.object({ ...typeFields, active: z.boolean() }).partial();

const BookableCoach = z.object({ userId: id, name: z.string(), photoUrl: z.string().nullable() });
const Place = z.object({ id, name: z.string(), timezone: z.string() });

/** A type as those who book it see it. */
export const PublicAppointmentType = z.object({
  id,
  name: z.string(),
  description: z.string().nullable(),
  durationMinutes: z.number().int(),
  capacity: z.number().int(),
  totalAmount: z.number().int().nullable(),
  currency: z.string(),
  bookingHorizonDays: z.number().int(),
  /** Coaches who offer it and have given their hours. */
  coaches: z.array(BookableCoach),
  locations: z.array(Place),
  /** What canceling late or not coming costs, in a sentence or two. */
  terms: z.string(),
});
export const MyAppointmentType = PublicAppointmentType.extend({
  /** The membership or pack a booking would draw on, judged for now. */
  coveredBy: z.object({ subscriptionId: id, planName: z.string(), usesCredit: z.boolean() }).nullable(),
  /** Why nothing covers it. */
  uncovered: z.string().nullable(),
});
export const PublicBooking = z.object({ gymName: z.string(), types: z.array(PublicAppointmentType) });

// Times -----------------------------------------------------------------------

export const AppointmentSlotsQuery = z.object({
  from: isoDateTime,
  to: isoDateTime,
  coachUserId: id.optional(),
  locationId: id.optional(),
});
export const MyAppointmentSlotsQuery = AppointmentSlotsQuery.extend({
  /** One's own booking that is about to be moved: the time it takes up now counts as free. */
  moving: id.optional(),
});
export const AppointmentSlot = z.object({
  startsAt: z.iso.datetime(),
  endsAt: z.iso.datetime(),
  coachUserId: id,
  locationId: id,
  seatsLeft: z.number().int(),
});

// Appointments ----------------------------------------------------------------

export const AppointmentBookingStatus = z.enum(['booked', 'completed', 'canceled', 'no_show']);

/**
 * What pays for a place. `unpaid`: to be paid at the gym, or a charge has failed. `pending`: a charge has no outcome yet.
 * Of a repeating appointment only, `planned`: it will be paid closer to the time, by a plan that has yet to renew or by a
 * charge; `uncovered`: a plan should pay for it, and none does.
 */
export const AppointmentPayment = z.object({
  kind: z.enum(['credit', 'membership', 'paid', 'unpaid', 'pending', 'refunded', 'free', 'planned', 'uncovered']),
  /** For `credit` and `membership`, and for `planned` with a plan. */
  planName: z.string().nullable(),
  /** For `planned` with a charge: when that is made. */
  chargeAt: z.iso.datetime().nullable(),
  /** For `uncovered`: why, as a sentence. */
  problem: z.string().nullable(),
  invoiceId: id.nullable(),
  feeInvoiceId: id.nullable(),
});

const when = { startsAt: z.iso.datetime(), endsAt: z.iso.datetime() };

/** That a place is one of a repeating appointment. */
const InSeries = z.object({
  id,
  everyWeeks: z.number().int(),
  /** How many of them are booked and still to come. */
  remaining: z.number().int(),
});

export const AppointmentClient = z.object({
  /** The id of their booking. */
  id,
  person: z.object({ id, firstName: z.string(), lastName: z.string(), status: z.string() }),
  status: AppointmentBookingStatus,
  /** Canceled after the cutoff. */
  late: z.boolean(),
  checkedIn: z.boolean(),
  payment: AppointmentPayment,
  series: InSeries.nullable(),
  createdAt: z.iso.datetime(),
});
/** An appointment as staff see it. */
export const Appointment = z.object({
  id,
  type: Named,
  coach: BookableCoach,
  location: Place,
  ...when,
  capacity: z.number().int(),
  status: z.enum(['scheduled', 'canceled']),
  clients: z.array(AppointmentClient),
  /** What speaks against its coach as things are now, e.g. leave approved since. Empty once it is over. */
  issues: z.array(z.string()),
});
/** One person's place, as staff see it on that person's profile. */
export const PersonAppointment = z.object({
  id,
  appointmentId: id,
  type: Named,
  coach: BookableCoach,
  location: Place,
  ...when,
  status: AppointmentBookingStatus,
  late: z.boolean(),
  payment: AppointmentPayment,
  series: InSeries.nullable(),
});
export const ListAppointmentsQuery = z.object({
  from: isoDateTime,
  to: isoDateTime,
  coachUserId: id.optional(),
  locationId: id.optional(),
});

/** One's own place in an appointment. */
export const MyAppointment = PersonAppointment.extend({
  checkedIn: z.boolean(),
  /** Until when it can be moved, or canceled at no cost. */
  changeUntil: z.iso.datetime(),
  /** What happens if it is canceled now, as a sentence. */
  cancelNow: z.string(),
  canCancel: z.boolean(),
  canReschedule: z.boolean(),
});

const requestId = z.uuid().describe('Made by the client. The same id never books twice.');
const MethodPayment = z.object({ type: z.literal('method'), paymentMethodId: id });
/** Draws on a membership or pack. */
const PlanPayment = z.object({ type: z.literal('plan') });

export const MyBookAppointmentBody = z.object({
  requestId,
  typeId: id,
  coachUserId: id,
  locationId: id,
  startsAt: isoDateTime,
  /** Not needed for a free appointment. */
  payment: z.discriminatedUnion('type', [PlanPayment, MethodPayment]).optional(),
});
const StaffPayment = z.discriminatedUnion('type', [
  PlanPayment,
  MethodPayment,
  /** Money already taken outside OpenJim. */
  z.object({ type: z.literal('manual'), note: z.string().max(200).optional() }),
  /** Leaves an open invoice. */
  z.object({ type: z.literal('later') }),
  z.object({ type: z.literal('free') }),
]);
export const StaffBookAppointmentBody = z.object({
  requestId,
  personId: id,
  typeId: id,
  coachUserId: id,
  locationId: id,
  startsAt: isoDateTime,
  payment: StaffPayment,
  /** Book although required documents are unsigned, or the coach is away or outside their hours. Never makes a coach be in two places. */
  override: z.boolean().default(false),
});
export const RescheduleAppointmentBody = z.object({ coachUserId: id, locationId: id, startsAt: isoDateTime });
export const MoveAppointmentBody = RescheduleAppointmentBody.extend({ override: z.boolean().default(false) });
export const CancelBookingBody = z.object({
  /** Apply what the type says about canceling late. Otherwise the credit or payment goes back whatever the time. */
  applyPolicy: z.boolean().default(false),
});
export const AppointmentOutcomeBody = z.object({
  outcome: z.enum(['completed', 'no_show']),
  /** For a no-show: return the credit or payment and charge no fee. */
  waive: z.boolean().default(false),
});

// Repeating appointments ------------------------------------------------------

/** A series is booked as separate appointments for its dates: at most this many, and none more than a year ahead. */
export const MAX_SERIES_DATES = 52;

const localTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use 24-hour HH:MM');
const everyWeeks = z.number().int().min(1).max(4);
/** A date and time on the clock at the location. */
const LocalTime = z.object({ date: z.iso.date(), time: localTime });
/** With the `problems` shown for it that may be set aside, by their message. Any other refuses the whole request. */
const AgreedDate = LocalTime.extend({ accept: z.array(z.string().max(1000)).max(20).default([]) });

const seriesFields = { personId: id, typeId: id, coachUserId: id, locationId: id, payment: StaffPayment };
export const PreviewSeriesBody = z.object({
  ...seriesFields,
  when: z.union([
    z.object({
      startsOn: z.iso.date(),
      time: localTime,
      everyWeeks,
      end: z.union([z.object({ times: z.number().int().min(2).max(MAX_SERIES_DATES) }), z.object({ until: z.iso.date() })]),
    }),
    z.object({ dates: z.array(LocalTime).min(1).max(MAX_SERIES_DATES) }),
  ]),
});
export const BookSeriesBody = z.object({
  ...seriesFields,
  requestId,
  everyWeeks,
  dates: z.array(AgreedDate).min(1).max(MAX_SERIES_DATES),
  /** Book although required documents are unsigned. */
  override: z.boolean().default(false),
});

/** A date looked at before anything is booked or moved. */
export const SeriesDate = LocalTime.extend({
  ...when,
  /** Set when the clocks change that day, so that this time does not exist or comes twice. */
  note: z.string().nullable(),
  /** What stands in its way. Nothing: it can be booked. */
  problems: z.array(z.object({ message: z.string(), canAccept: z.boolean() })),
  /** What will pay for it, in a few words. */
  payment: z.string().nullable(),
});
export const MovedDate = SeriesDate.extend({ bookingId: id, /** When it is now. */ from: z.iso.datetime() });

export const SeriesScope = z.enum(['following', 'all']).describe('`following`: this one and those after it. `all`: every one still to come');
export const PreviewSeriesMoveBody = z.object({
  coachUserId: id,
  locationId: id,
  when: z.union([
    /** Where this one goes. The others move by as many days, to the same time. */
    LocalTime.extend({ scope: SeriesScope }),
    z.object({ dates: z.array(LocalTime.extend({ bookingId: id })).min(1).max(MAX_SERIES_DATES) }),
  ]),
});
export const MoveSeriesBody = z.object({
  coachUserId: id,
  locationId: id,
  /** Those left out stay where they are. */
  dates: z.array(AgreedDate.extend({ bookingId: id })).min(1).max(MAX_SERIES_DATES),
});
export const CancelSeriesBody = CancelBookingBody.extend({ scope: SeriesScope });

export const AppointmentSeries = z.object({
  id,
  everyWeeks: z.number().int(),
  /** All of them, soonest first, including past and canceled ones. */
  appointments: z.array(PersonAppointment),
});

// Without an account ----------------------------------------------------------

export const PublicBookAppointmentBody = z.object({
  requestId,
  typeId: id,
  coachUserId: id,
  locationId: id,
  startsAt: isoDateTime,
  firstName: z.string().trim().min(1).max(80),
  lastName: z.string().trim().min(1).max(80),
  email: z.email().max(254),
  phone: z.string().trim().max(40).optional(),
});
export const GuestAppointment = z.object({
  gymName: z.string(),
  gymSlug: z.string(),
  type: z.string(),
  coach: z.string(),
  location: Place,
  ...when,
  status: AppointmentBookingStatus,
  canCancel: z.boolean(),
  /** What is still to be paid at the gym, tax included. */
  dueAmount: z.number().int(),
  currency: z.string(),
});
export const GuestBooking = GuestAppointment.extend({ /** Opens this booking again. */ token: z.string() });

// Notes about clients ---------------------------------------------------------

export const ClientNote = z.object({ id, body: z.string(), createdAt: z.iso.datetime(), updatedAt: z.iso.datetime() });
export const CreateClientNoteBody = z.object({ requestId: id, body: z.string().trim().min(1).max(5000) });
export const UpdateClientNoteBody = CreateClientNoteBody.pick({ body: true });
