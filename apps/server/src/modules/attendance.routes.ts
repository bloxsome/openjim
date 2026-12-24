import { api } from '@openjim/contracts';
import { eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppDeps } from '../app.js';
import { appointments, classSessions } from '../db/schema.js';
import { badRequest, notFound } from '../lib/errors.js';
import {
  assertPerson,
  book,
  cancelReservation,
  checkInToOpenGym,
  checkInToSession,
  checkinHistory,
  reservationView,
  toCheckin,
  toStaffCheckin,
  upcomingReservations,
} from './attendance.service.js';
import { checkInToAppointment } from './appointments/booking.js';
import { moveMoney, type AfterCommit } from './appointments/payment.js';
import { assertAppCheckin } from './checkin/gym-code.js';
import { getCheckinSettings } from './checkin/settings.js';
import { getSessionsByIds, lockSession, toSession } from './schedule.service.js';

const OrgParams = z.object({ orgId: z.uuid() });
const ReservationParams = OrgParams.extend({ reservationId: z.uuid() });
const errors = { 400: api.ErrorResponse, 403: api.ErrorResponse, 404: api.ErrorResponse, 409: api.ErrorResponse };

type CheckedIn = Awaited<ReturnType<typeof checkInToSession>> & AfterCommit;

const bookingRefusals =
  'Refusals carry a specific error code: `session_canceled`, `session_started`, `already_booked` (409), `waiver_required`, `no_membership` (403).';

export const attendanceRoutes =
  (deps: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    const { db, auth } = deps;
    // Reservations: staff ----------------------------------------------------

    app.post(
      '/orgs/:orgId/class-sessions/:sessionId/reservations',
      {
        schema: {
          tags: ['reservations'],
          summary: 'Book a person into a class',
          description: `Books a spot, or a waitlist place when the class is full. \`override\` books regardless of waivers, membership, capacity and start time, and takes no credit. ${bookingRefusals}`,
          params: OrgParams.extend({ sessionId: z.uuid() }),
          body: api.StaffBookBody,
          response: { 201: api.Reservation, ...errors },
        },
      },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'attendance.manage');
        const reservation = await db.withOrg(ctx.orgId, async (tx) => {
          await assertPerson(tx, req.body.personId);
          const session = await lockSession(tx, req.params.sessionId);
          if (!session) throw notFound('Class not found');
          const row = await book(tx, session, req.body.personId, { override: req.body.override, now: new Date() });
          return reservationView(tx, row.id);
        });
        return reply.code(201).send(reservation);
      },
    );

    app.delete(
      '/orgs/:orgId/reservations/:reservationId',
      {
        schema: {
          tags: ['reservations'],
          summary: "Cancel a person's reservation",
          description: 'Returns the held credit and gives the spot to the first eligible person on the waitlist. Allowed after the class has started.',
          params: ReservationParams,
          response: { 200: api.Reservation, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'attendance.manage');
        return db.withOrg(ctx.orgId, async (tx) => {
          await cancelReservation(tx, req.params.reservationId, { now: new Date() });
          return reservationView(tx, req.params.reservationId);
        });
      },
    );

    // Reservations: member ---------------------------------------------------

    app.get(
      '/my/orgs/:orgId/reservations',
      {
        schema: {
          tags: ['my'],
          summary: 'My upcoming bookings and waitlist places',
          description: 'Classes that have not ended yet, soonest first.',
          params: OrgParams,
          response: { 200: z.array(api.MyReservation), ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.personContext(req, req.params.orgId);
        return db.withOrg(ctx.orgId, async (tx) => {
          const views = await upcomingReservations(tx, ctx.personId, new Date());
          const sessions = await getSessionsByIds(tx, views.map((v) => v.sessionId));
          return views.map((view) => ({ ...view, session: toSession(sessions.get(view.sessionId)!) }));
        });
      },
    );

    app.post(
      '/my/orgs/:orgId/reservations',
      {
        schema: {
          tags: ['my'],
          summary: 'Book myself into a class',
          description: `Books a spot, or a waitlist place when the class is full. ${bookingRefusals}`,
          params: OrgParams,
          body: api.MyBookBody,
          response: { 201: api.Reservation, ...errors },
        },
      },
      async (req, reply) => {
        const ctx = await auth.personContext(req, req.params.orgId);
        const reservation = await db.withOrg(ctx.orgId, async (tx) => {
          const session = await lockSession(tx, req.body.sessionId);
          if (!session) throw notFound('Class not found');
          const row = await book(tx, session, ctx.personId, { override: false, now: new Date() });
          return reservationView(tx, row.id);
        });
        return reply.code(201).send(reservation);
      },
    );

    app.delete(
      '/my/orgs/:orgId/reservations/:reservationId',
      {
        schema: {
          tags: ['my'],
          summary: 'Cancel my reservation',
          description: 'Returns the held credit. Refused with `session_started` (409) once the class has begun.',
          params: ReservationParams,
          response: { 200: api.Reservation, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.personContext(req, req.params.orgId);
        return db.withOrg(ctx.orgId, async (tx) => {
          await cancelReservation(tx, req.params.reservationId, { asPersonId: ctx.personId, now: new Date() });
          return reservationView(tx, req.params.reservationId);
        });
      },
    );

    // Check-ins --------------------------------------------------------------

    app.post(
      '/orgs/:orgId/checkins',
      {
        schema: {
          tags: ['checkins'],
          summary: 'Check a person in',
          description:
            'With `sessionId`: to a class, for which the person needs a booked spot (`not_booked`, 409). With `appointmentId`: to an appointment the person is booked into. With neither: an open-gym visit at `locationId`, which uses one credit if the membership counts them. ' +
            'The gym’s check-in settings decide whether `waiver_required`, `no_membership`, `no_credits` and `past_due` (403) refuse, warn or are ignored; what was let pass is in `problems`. ' +
            '`override` with a `reason` sets a refusal aside, and gives someone without a booking a spot, which takes no credit. ' +
            'Checking in again to the same class, or to open gym within the time the gym has set, returns the existing check-in with 200 instead of 201.',
          params: OrgParams,
          body: api.StaffCheckinBody,
          response: { 200: api.StaffCheckin, 201: api.StaffCheckin, ...errors },
        },
      },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'attendance.manage');
        const { personId, sessionId, appointmentId, locationId, method, override, reason } = req.body;
        if (!sessionId && !appointmentId && !locationId) throw badRequest('Give a sessionId or appointmentId, or a locationId for an open-gym visit');
        if (sessionId && appointmentId) throw badRequest('Give a sessionId or an appointmentId, not both');
        const now = new Date();
        if (override && !reason) throw badRequest('Say why you are setting the rules aside');
        const result = await db.withOrg(ctx.orgId, async (tx): Promise<CheckedIn> => {
          await assertPerson(tx, personId);
          const checkin = {
            method,
            settings: await getCheckinSettings(tx),
            now,
            override: override ? { userId: ctx.user.id, reason: reason! } : undefined,
          };
          if (appointmentId) return checkInToAppointment(tx, appointmentId, personId, checkin);
          return sessionId ? checkInToSession(tx, sessionId, personId, checkin) : checkInToOpenGym(tx, ctx.orgId, personId, locationId!, checkin);
        });
        await moveMoney(deps, ctx.orgId, result, now);
        return reply.code(result.created ? 201 : 200).send(toStaffCheckin(result.checkin));
      },
    );

    app.post(
      '/my/orgs/:orgId/checkins',
      {
        // Per member, not per address, which a gym's visitors share. It also is what makes a six-digit gym code safe from guessing.
        config: { rateLimit: { max: 20, timeWindow: '1 minute', keyGenerator: auth.callerKey } },
        schema: {
          tags: ['my'],
          summary: 'Check myself in to a class or appointment I booked',
          description:
            'If the gym takes check-ins from the app (`app_checkin_off`, 403), and with the code shown at the gym if it asks for one (`gym_code_required`, `gym_code_wrong`, 403). ' +
            'Open from the time in the check-in settings until the class ends (`checkin_not_open` / `checkin_closed`, 409). Needs a booked spot (`not_booked`, 409), and is refused as at the front desk: `waiver_required`, `no_membership`, `no_credits`, `past_due` (403). ' +
            'A repeat returns the existing check-in with 200.',
          params: OrgParams,
          body: api.MyCheckinBody,
          response: { 200: api.Checkin, 201: api.Checkin, ...errors },
        },
      },
      async (req, reply) => {
        const ctx = await auth.personContext(req, req.params.orgId);
        const { sessionId, appointmentId, gymCode } = req.body;
        if (!sessionId === !appointmentId) throw badRequest('Give either a sessionId or an appointmentId');
        const now = new Date();
        const result = await db.withOrg(ctx.orgId, async (tx): Promise<CheckedIn> => {
          const [place] = sessionId
            ? await tx.select({ locationId: classSessions.locationId }).from(classSessions).where(eq(classSessions.id, sessionId))
            : await tx.select({ locationId: appointments.locationId }).from(appointments).where(eq(appointments.id, appointmentId!));
          if (!place) throw notFound(sessionId ? 'Class not found' : 'Appointment not found');
          const settings = await getCheckinSettings(tx);
          await assertAppCheckin(tx, settings, { orgId: ctx.orgId, locationId: place.locationId, code: gymCode, now });
          const checkin = { method: 'app' as const, settings, selfService: true, now };
          return sessionId ? checkInToSession(tx, sessionId, ctx.personId, checkin) : checkInToAppointment(tx, appointmentId!, ctx.personId, checkin);
        });
        await moveMoney(deps, ctx.orgId, result, now);
        return reply.code(result.created ? 201 : 200).send(toCheckin(result.checkin));
      },
    );

    app.get(
      '/orgs/:orgId/people/:personId/checkins',
      {
        schema: {
          tags: ['checkins'],
          summary: "A person's check-ins, newest first",
          description: 'The 100 most recent.',
          params: OrgParams.extend({ personId: z.uuid() }),
          response: { 200: z.array(api.StaffCheckin), ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'people.read');
        const rows = await db.withOrg(ctx.orgId, async (tx) => {
          await assertPerson(tx, req.params.personId);
          return checkinHistory(tx, req.params.personId);
        });
        return rows.map(({ checkin }) => toStaffCheckin(checkin));
      },
    );

    app.get(
      '/my/orgs/:orgId/checkins',
      {
        schema: {
          tags: ['my'],
          summary: 'My check-ins, newest first',
          description: 'The 100 most recent.',
          params: OrgParams,
          response: { 200: z.array(api.MyCheckin), ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.personContext(req, req.params.orgId);
        const rows = await db.withOrg(ctx.orgId, (tx) => checkinHistory(tx, ctx.personId));
        return rows.map(({ checkin, timezone }) => ({ ...toCheckin(checkin), timezone }));
      },
    );
  };
