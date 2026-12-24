import { api } from '@openjim/contracts';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppDeps } from '../../app.js';
import type { OrgContext } from '../../auth.js';
import type { Tx } from '../../db/client.js';
import { forbidden } from '../../lib/errors.js';
import { uniquely } from '../../lib/pg.js';
import { assertPerson } from '../attendance.service.js';
import { getCheckinSettings } from '../checkin/settings.js';
import { assertSelfOr } from '../coaching/coaches.routes.js';
import { bookAppointment, cancelAppointment, cancelBooking, moveAppointment, rescheduleBooking, setOutcome } from './booking.js';
import { addNote, changeNote, listNotes, removeNote } from './notes.js';
import { moveMoney, takePayment, type AfterCommit } from './payment.js';
import { bookSeries, cancelSeries, moveSeries, payWhatIsDue, previewSeries, previewSeriesMove } from './series.js';
import { openSlots, toSlot } from './slots.js';
import { createType, getType, listTypes, updateType } from './types.js';
import { appointmentOf, getAppointment, getSeries, listAppointments, personAppointments } from './views.js';

const OrgParams = z.object({ orgId: z.uuid() });
const TypeParams = OrgParams.extend({ typeId: z.uuid() });
const AppointmentParams = OrgParams.extend({ appointmentId: z.uuid() });
const BookingParams = OrgParams.extend({ bookingId: z.uuid() });
const PersonParams = OrgParams.extend({ personId: z.uuid() });
const errors = { 400: api.ErrorResponse, 402: api.ErrorResponse, 403: api.ErrorResponse, 404: api.ErrorResponse, 409: api.ErrorResponse, 502: api.ErrorResponse };

/** Two types of one name could not be told apart when booking. */
const NAME_TAKEN = 'There is already an appointment type with this name';

export const rangeOf = ({ from, to, ...rest }: { from: string; to: string; coachUserId?: string | undefined; locationId?: string | undefined }) => ({ ...rest, from: new Date(from), to: new Date(to) });
export const placeOf = (p: { coachUserId: string; locationId: string; startsAt: string }) => ({ coachUserId: p.coachUserId, locationId: p.locationId, startsAt: new Date(p.startsAt) });

export const appointmentRoutes =
  (deps: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    const { db, auth } = deps;

    // Types ------------------------------------------------------------------

    const typeView = async (tx: Tx, typeId: string) => (await listTypes(tx)).find((t) => t.id === typeId)!;

    app.get(
      '/orgs/:orgId/appointment-types',
      {
        schema: { tags: ['appointments'], summary: 'List appointment types, including inactive ones', params: OrgParams, response: { 200: z.array(api.AppointmentType), ...errors } },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId);
        return db.withOrg(ctx.orgId, listTypes);
      },
    );

    app.post(
      '/orgs/:orgId/appointment-types',
      {
        schema: {
          tags: ['appointments'],
          summary: 'Create an appointment type',
          description: 'To have a membership or pack pay for it, add it to that plan.',
          params: OrgParams,
          body: api.CreateAppointmentTypeBody,
          response: { 201: api.AppointmentType, ...errors },
        },
      },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'schedule.manage');
        const type = await uniquely(NAME_TAKEN, db.withOrg(ctx.orgId, async (tx) => typeView(tx, (await createType(tx, ctx.orgId, req.body)).id)));
        return reply.code(201).send(type);
      },
    );

    app.patch(
      '/orgs/:orgId/appointment-types/:typeId',
      {
        schema: {
          tags: ['appointments'],
          summary: 'Change an appointment type, or stop or resume offering it',
          description: 'Appointments that are already booked keep their time, length and price. The rules for canceling and not coming apply to them as well.',
          params: TypeParams,
          body: api.UpdateAppointmentTypeBody,
          response: { 200: api.AppointmentType, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'schedule.manage');
        return uniquely(NAME_TAKEN, db.withOrg(ctx.orgId, async (tx) => typeView(tx, (await updateType(tx, ctx.orgId, req.params.typeId, req.body)).id)));
      },
    );

    app.get(
      '/orgs/:orgId/appointment-types/:typeId/slots',
      {
        schema: {
          tags: ['appointments'],
          summary: 'Free times for a type of appointment',
          description:
            'Within `from` and `to`, at most 31 days apart, and within the notice and horizon of the type. Coaches who have not given their hours are not listed; staff can still book them.',
          params: TypeParams,
          querystring: api.AppointmentSlotsQuery,
          response: { 200: z.array(api.AppointmentSlot), ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId);
        return db.withOrg(ctx.orgId, async (tx) => (await openSlots(tx, await getType(tx, req.params.typeId), rangeOf(req.query), { now: new Date() })).map(toSlot));
      },
    );

    // Appointments -----------------------------------------------------------

    /** Their own, or anybody's with `appointment.manage`. */
    const assertCoachOr = (ctx: OrgContext, coachUserId: string) => assertSelfOr(ctx, coachUserId, 'appointment.manage');

    app.get(
      '/orgs/:orgId/appointments',
      {
        schema: {
          tags: ['appointments'],
          summary: 'Appointments between two instants, earliest first',
          description: 'At most 62 days apart, including canceled ones. Without `appointment.manage`, only my own.',
          params: OrgParams,
          querystring: api.ListAppointmentsQuery,
          response: { 200: z.array(api.Appointment), ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId);
        const coachUserId = req.query.coachUserId ?? (ctx.permissions.has('appointment.manage') ? undefined : ctx.user.id);
        if (coachUserId) assertCoachOr(ctx, coachUserId);
        return db.withOrg(ctx.orgId, (tx) => listAppointments(tx, { ...req.query, coachUserId }, new Date()));
      },
    );

    app.get(
      '/orgs/:orgId/appointments/:appointmentId',
      { schema: { tags: ['appointments'], summary: 'Get an appointment', params: AppointmentParams, response: { 200: api.Appointment, ...errors } } },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId);
        const appointment = await db.withOrg(ctx.orgId, (tx) => getAppointment(tx, req.params.appointmentId, new Date()));
        assertCoachOr(ctx, appointment.coach.userId);
        return appointment;
      },
    );

    /** Recording or taking money is not part of coaching. */
    const assertMayTake = (ctx: OrgContext, payment: { type: string }) => {
      if ((payment.type === 'method' || payment.type === 'manual') && !ctx.permissions.has('billing.manage')) throw forbidden();
    };

    const viewOf = (orgId: string, bookingId: string) => db.withOrg(orgId, async (tx) => getAppointment(tx, (await appointmentOf(tx, bookingId)).id, new Date()));

    app.post(
      '/orgs/:orgId/appointments',
      {
        schema: {
          tags: ['appointments'],
          summary: 'Book an appointment for someone',
          description:
            'Any time the coach is free, whether or not it is on offer to members. `slot_taken` (409) when they are busy; `coach_issues` (409) when they are away, outside their hours or do not offer it, and `waiver_required` (403), which `override` sets aside. ' +
            'Booking the time of an existing appointment of the same type adds the person to it while there is room.',
          params: OrgParams,
          body: api.StaffBookAppointmentBody,
          response: { 201: api.Appointment, ...errors },
        },
      },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId);
        assertCoachOr(ctx, req.body.coachUserId);
        const { requestId, typeId, personId, payment, override } = req.body;
        assertMayTake(ctx, payment);
        const now = new Date();
        const booked = await db.withOrg(ctx.orgId, (tx) =>
          bookAppointment(tx, { requestId, typeId, personId, payment, ...placeOf(req.body), by: { kind: 'staff', override }, byUserId: ctx.user.id }, now),
        );
        await takePayment(deps, ctx.orgId, booked, now);
        return reply.code(201).send(await viewOf(ctx.orgId, booked.booking.id));
      },
    );

    app.post(
      '/orgs/:orgId/appointments/:appointmentId/move',
      {
        schema: {
          tags: ['appointments'],
          summary: 'Move an appointment, with everyone in it, to another time, coach or location',
          description: 'What paid for it goes on paying, however late it is. Refusals as for booking.',
          params: AppointmentParams,
          body: api.MoveAppointmentBody,
          response: { 200: api.Appointment, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId);
        const now = new Date();
        return db.withOrg(ctx.orgId, async (tx) => {
          assertCoachOr(ctx, (await getAppointment(tx, req.params.appointmentId, now)).coach.userId);
          assertCoachOr(ctx, req.body.coachUserId);
          await moveAppointment(tx, req.params.appointmentId, placeOf(req.body), ctx.user.id, req.body.override, now);
          return getAppointment(tx, req.params.appointmentId, now);
        });
      },
    );

    app.post(
      '/orgs/:orgId/appointments/:appointmentId/cancel',
      {
        schema: {
          tags: ['appointments'],
          summary: 'Call an appointment off for everyone in it',
          description: 'Credits and payments go back whatever the time. Canceling a canceled appointment changes nothing.',
          params: AppointmentParams,
          response: { 200: api.Appointment, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId);
        const now = new Date();
        const after = await db.withOrg(ctx.orgId, async (tx) => {
          assertCoachOr(ctx, (await getAppointment(tx, req.params.appointmentId, now)).coach.userId);
          return cancelAppointment(tx, req.params.appointmentId, ctx.user.id, now);
        });
        await moveMoney(deps, ctx.orgId, after, now);
        return db.withOrg(ctx.orgId, (tx) => getAppointment(tx, req.params.appointmentId, now));
      },
    );

    // One person's place -----------------------------------------------------

    /** Change one booking, if the appointment it is in is mine to change, and answer with that appointment. */
    async function change(ctx: OrgContext, bookingId: string, act: (tx: Tx, now: Date) => Promise<AfterCommit | void>) {
      const now = new Date();
      const after = await db.withOrg(ctx.orgId, async (tx) => {
        assertCoachOr(ctx, (await appointmentOf(tx, bookingId)).coachUserId);
        return act(tx, now);
      });
      await moveMoney(deps, ctx.orgId, after ?? {}, now);
      return viewOf(ctx.orgId, bookingId);
    }

    app.post(
      '/orgs/:orgId/appointment-bookings/:bookingId/reschedule',
      {
        schema: {
          tags: ['appointments'],
          summary: 'Move one person to another time, leaving the others in the appointment where they are',
          params: BookingParams,
          body: api.MoveAppointmentBody,
          response: { 200: api.Appointment, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId);
        assertCoachOr(ctx, req.body.coachUserId);
        const { override } = req.body;
        return change(ctx, req.params.bookingId, (tx, now) =>
          rescheduleBooking(tx, req.params.bookingId, placeOf(req.body), { kind: 'staff', userId: ctx.user.id }, { kind: 'staff', override }, now),
        );
      },
    );

    app.post(
      '/orgs/:orgId/appointment-bookings/:bookingId/cancel',
      {
        schema: {
          tags: ['appointments'],
          summary: "Cancel one person's place",
          description: 'Returns the credit or payment, unless `applyPolicy` is set and the time to cancel at no cost is over.',
          params: BookingParams,
          body: api.CancelBookingBody,
          response: { 200: api.Appointment, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId);
        return change(ctx, req.params.bookingId, (tx, now) => cancelBooking(tx, req.params.bookingId, { kind: 'staff', userId: ctx.user.id }, req.body, now));
      },
    );

    app.post(
      '/orgs/:orgId/appointment-bookings/:bookingId/outcome',
      {
        schema: {
          tags: ['appointments'],
          summary: 'Record whether someone came',
          description:
            '`completed` also checks them in. `no_show` applies the rule of the type unless `waive` is set. A no-show can still be put right to `completed`, which takes back the fee.',
          params: BookingParams,
          body: api.AppointmentOutcomeBody,
          response: { 200: api.Appointment, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId);
        return change(ctx, req.params.bookingId, async (tx, now) =>
          setOutcome(tx, req.params.bookingId, req.body, { method: 'staff', settings: await getCheckinSettings(tx), now }),
        );
      },
    );

    // Repeating appointments -------------------------------------------------

    app.post(
      '/orgs/:orgId/appointment-series/preview',
      {
        schema: {
          tags: ['appointments'],
          summary: 'Look at the dates of a repeating appointment before booking it',
          description:
            'For the same time on the clock every 1 to 4 weeks, or for a list of dates to look at again. Each comes with what stands in its way and what will pay for it. ' +
            'Problems with `canAccept` can be set aside when booking, by naming them in `accept`; the others need another date. Books nothing.',
          params: OrgParams,
          body: api.PreviewSeriesBody,
          response: { 200: z.array(api.SeriesDate), ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId);
        assertCoachOr(ctx, req.body.coachUserId);
        assertMayTake(ctx, req.body.payment);
        return db.withOrg(ctx.orgId, (tx) => previewSeries(tx, req.body, new Date()));
      },
    );

    app.post(
      '/orgs/:orgId/appointment-series',
      {
        schema: {
          tags: ['appointments'],
          summary: 'Book a repeating appointment for someone',
          description:
            'Books every date in the list as an appointment of its own, or none of them: `dates_changed` (409) names what stands in the way and is not in `accept`. ' +
            'A plan pays for the dates it covers now, and for the others as soon as it does. A payment method is charged for each date by itself, when canceling it begins to cost something and a day before at the latest. ' +
            '`waiver_required` (403) can be set aside with `override`.',
          params: OrgParams,
          body: api.BookSeriesBody,
          response: { 201: api.AppointmentSeries, ...errors },
        },
      },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId);
        assertCoachOr(ctx, req.body.coachUserId);
        assertMayTake(ctx, req.body.payment);
        const now = new Date();
        const seriesId = await db.withOrg(ctx.orgId, (tx) => bookSeries(tx, { ...req.body, byUserId: ctx.user.id }, now));
        await payWhatIsDue(deps, ctx.orgId, seriesId, now);
        return reply.code(201).send(await db.withOrg(ctx.orgId, (tx) => getSeries(tx, seriesId)));
      },
    );

    const mayChange = (ctx: OrgContext) => (coachUserId: string) => assertCoachOr(ctx, coachUserId);

    app.post(
      '/orgs/:orgId/appointment-bookings/:bookingId/series/move/preview',
      {
        schema: {
          tags: ['appointments'],
          summary: 'Look at where the appointments of a series would go before moving them',
          description: 'Those that are over or canceled are left out. Moves nothing.',
          params: BookingParams,
          body: api.PreviewSeriesMoveBody,
          response: { 200: z.array(api.MovedDate), ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId);
        assertCoachOr(ctx, req.body.coachUserId);
        return db.withOrg(ctx.orgId, (tx) => previewSeriesMove(tx, req.params.bookingId, req.body, mayChange(ctx), new Date()));
      },
    );

    app.post(
      '/orgs/:orgId/appointment-bookings/:bookingId/series/move',
      {
        schema: {
          tags: ['appointments'],
          summary: 'Move several appointments of a series, or none of them',
          description: 'What paid for them goes on paying. Refused with `dates_changed` (409) as for booking.',
          params: BookingParams,
          body: api.MoveSeriesBody,
          response: { 200: api.AppointmentSeries, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId);
        assertCoachOr(ctx, req.body.coachUserId);
        return db.withOrg(ctx.orgId, async (tx) => getSeries(tx, await moveSeries(tx, req.params.bookingId, req.body, ctx.user.id, mayChange(ctx), new Date())));
      },
    );

    app.post(
      '/orgs/:orgId/appointment-bookings/:bookingId/series/cancel',
      {
        schema: {
          tags: ['appointments'],
          summary: 'Cancel this and the following appointments of a series, or all that are still to come',
          description: 'Each is canceled as it would be by itself: `applyPolicy` applies the rule for canceling late to those it is too late for.',
          params: BookingParams,
          body: api.CancelSeriesBody,
          response: { 200: api.AppointmentSeries, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId);
        const now = new Date();
        const { seriesId, ...after } = await db.withOrg(ctx.orgId, (tx) => cancelSeries(tx, req.params.bookingId, req.body, ctx.user.id, mayChange(ctx), now));
        await moveMoney(deps, ctx.orgId, after, now);
        return db.withOrg(ctx.orgId, (tx) => getSeries(tx, seriesId));
      },
    );

    // Clients ----------------------------------------------------------------

    app.get(
      '/orgs/:orgId/people/:personId/appointments',
      {
        schema: {
          tags: ['appointments'],
          summary: "A person's appointments, latest first",
          description: 'The 100 latest.',
          params: PersonParams,
          response: { 200: z.array(api.PersonAppointment), ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'people.read');
        return db.withOrg(ctx.orgId, async (tx) => {
          await assertPerson(tx, req.params.personId);
          return personAppointments(tx, req.params.personId);
        });
      },
    );

    const notes = '/orgs/:orgId/people/:personId/client-notes';
    const NoteParams = PersonParams.extend({ noteId: z.uuid() });
    const authorOf = (ctx: OrgContext) => ({ orgId: ctx.orgId, userId: ctx.user.id });

    app.get(
      notes,
      {
        schema: {
          tags: ['appointments'],
          summary: 'My private notes about a client, newest first',
          description: 'Only whoever wrote a note can read it; owners cannot either.',
          params: PersonParams,
          response: { 200: z.array(api.ClientNote), ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'people.read');
        return db.withOrg(ctx.orgId, (tx) => listNotes(tx, authorOf(ctx), req.params.personId));
      },
    );

    app.post(
      notes,
      { schema: { tags: ['appointments'], summary: 'Write a private note about a client', params: PersonParams, body: api.CreateClientNoteBody, response: { 201: api.ClientNote, ...errors } } },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'people.read');
        const note = await db.withOrg(ctx.orgId, async (tx) => {
          await assertPerson(tx, req.params.personId);
          return addNote(tx, authorOf(ctx), req.params.personId, req.body);
        });
        return reply.code(201).send(note);
      },
    );

    app.patch(
      `${notes}/:noteId`,
      { schema: { tags: ['appointments'], summary: 'Change a note I wrote', params: NoteParams, body: api.UpdateClientNoteBody, response: { 200: api.ClientNote, ...errors } } },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'people.read');
        return db.withOrg(ctx.orgId, (tx) => changeNote(tx, authorOf(ctx), req.params.personId, req.params.noteId, req.body.body));
      },
    );

    app.delete(
      `${notes}/:noteId`,
      { schema: { tags: ['appointments'], summary: 'Delete a note I wrote', params: NoteParams, response: { 204: z.null(), ...errors } } },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'people.read');
        await db.withOrg(ctx.orgId, (tx) => removeNote(tx, authorOf(ctx), req.params.personId, req.params.noteId));
        return reply.code(204).send(null);
      },
    );
  };
