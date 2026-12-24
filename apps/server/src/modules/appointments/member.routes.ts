import { api } from '@openjim/contracts';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppDeps } from '../../app.js';
import type { PersonContext } from '../../auth.js';
import { notFound } from '../../lib/errors.js';
import { visitAccess } from '../eligibility.js';
import { bookAppointment, cancelBooking, ownAppointment, rescheduleBooking } from './booking.js';
import { moveMoney, takePayment } from './payment.js';
import { openSlots, toSlot } from './slots.js';
import { placeOf, rangeOf } from './staff.routes.js';
import { bookableTypes, getType } from './types.js';
import { myAppointments } from './views.js';

const OrgParams = z.object({ orgId: z.uuid() });
const TypeParams = OrgParams.extend({ typeId: z.uuid() });
const BookingParams = OrgParams.extend({ bookingId: z.uuid() });
const errors = { 400: api.ErrorResponse, 402: api.ErrorResponse, 403: api.ErrorResponse, 404: api.ErrorResponse, 409: api.ErrorResponse, 502: api.ErrorResponse };

/** Members see and change their own appointments only. */
export const myAppointmentRoutes =
  (deps: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    const { db, auth } = deps;

    const mine = async (ctx: PersonContext, bookingId: string) => {
      const [found] = await db.withOrg(ctx.orgId, (tx) => myAppointments(tx, ctx.personId, { upcoming: false, bookingId }, new Date()));
      if (!found) throw notFound('Appointment not found');
      return found;
    };

    app.get(
      '/my/orgs/:orgId/appointment-types',
      {
        schema: {
          tags: ['my'],
          summary: 'What I can book with a coach',
          description: 'With who offers it, where, and whether a membership or pack of mine pays for it.',
          params: OrgParams,
          response: { 200: z.array(api.MyAppointmentType), ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.personContext(req, req.params.orgId);
        return db.withOrg(ctx.orgId, async (tx) => {
          const types = await bookableTypes(tx, { publicOnly: false });
          const now = new Date();
          const access = await visitAccess(
            tx,
            ctx.personId,
            types.map(({ view }) => ({ kind: 'appointment', appointmentTypeId: view.id, at: now, locationId: view.locations[0]!.id })),
          );
          return types.map(({ view }, i) => ({ ...view, coveredBy: access[i]!.coveredBy, uncovered: access[i]!.refusal?.message ?? null }));
        });
      },
    );

    app.get(
      '/my/orgs/:orgId/appointment-types/:typeId/slots',
      {
        schema: {
          tags: ['my'],
          summary: 'Free times for a type of appointment',
          description: 'At most 31 days at a time. With `moving`, the time of that booking of mine counts as free.',
          params: TypeParams,
          querystring: api.MyAppointmentSlotsQuery,
          response: { 200: z.array(api.AppointmentSlot), ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.personContext(req, req.params.orgId);
        const { moving, ...range } = req.query;
        return db.withOrg(ctx.orgId, async (tx) => {
          const type = await getType(tx, req.params.typeId);
          if (!type.active && !moving) throw notFound('Appointment type not found');
          const own = moving ? await ownAppointment(tx, moving, ctx.personId) : undefined;
          return (await openSlots(tx, type, rangeOf(range), { now: new Date(), moving: own })).map(toSlot);
        });
      },
    );

    app.get(
      '/my/orgs/:orgId/appointments',
      {
        schema: {
          tags: ['my'],
          summary: 'My appointments',
          description: 'Those that are not over, soonest first. With `all`, past and canceled ones as well, latest first, at most 100.',
          params: OrgParams,
          querystring: z.object({ all: z.stringbool().default(false) }),
          response: { 200: z.array(api.MyAppointment), ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.personContext(req, req.params.orgId);
        return db.withOrg(ctx.orgId, (tx) => myAppointments(tx, ctx.personId, { upcoming: !req.query.all }, new Date()));
      },
    );

    app.post(
      '/my/orgs/:orgId/appointments',
      {
        schema: {
          tags: ['my'],
          summary: 'Book an appointment',
          description:
            'At one of the free times. Refused with `slot_taken` (409) when someone was faster, `payment_required` (400) without a way to pay, `payment_failed` (402) when the charge is declined, and `waiver_required`, `no_membership`, `no_credits` or `past_due` (403) as for classes.',
          params: OrgParams,
          body: api.MyBookAppointmentBody,
          response: { 201: api.MyAppointment, ...errors },
        },
      },
      async (req, reply) => {
        const ctx = await auth.personContext(req, req.params.orgId);
        const { requestId, typeId, payment } = req.body;
        const now = new Date();
        const booked = await db.withOrg(ctx.orgId, (tx) =>
          bookAppointment(tx, { requestId, typeId, payment, personId: ctx.personId, chosenBy: ctx.selfId, ...placeOf(req.body), by: { kind: 'client' }, byUserId: ctx.user.id }, now),
        );
        await takePayment(deps, ctx.orgId, booked, now);
        return reply.code(201).send(await mine(ctx, booked.booking.id));
      },
    );

    app.post(
      '/my/orgs/:orgId/appointments/:bookingId/reschedule',
      {
        schema: {
          tags: ['my'],
          summary: 'Move my appointment to another free time, or another coach',
          description: 'Keeps the credit or payment it was booked with. Refused with `too_late` (409) after `changeUntil`.',
          params: BookingParams,
          body: api.RescheduleAppointmentBody,
          response: { 200: api.MyAppointment, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.personContext(req, req.params.orgId);
        const actor = { kind: 'client' as const, personId: ctx.personId, userId: ctx.user.id };
        await db.withOrg(ctx.orgId, (tx) => rescheduleBooking(tx, req.params.bookingId, placeOf(req.body), actor, { kind: 'client' }, new Date()));
        return mine(ctx, req.params.bookingId);
      },
    );

    app.delete(
      '/my/orgs/:orgId/appointments/:bookingId',
      {
        schema: {
          tags: ['my'],
          summary: 'Cancel my appointment',
          description: '`cancelNow` of the appointment says what it costs at this moment. Refused with `session_started` (409) once it has begun.',
          params: BookingParams,
          response: { 200: api.MyAppointment, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.personContext(req, req.params.orgId);
        const now = new Date();
        const actor = { kind: 'client' as const, personId: ctx.personId, userId: ctx.user.id };
        const after = await db.withOrg(ctx.orgId, (tx) => cancelBooking(tx, req.params.bookingId, actor, { applyPolicy: true }, now));
        await moveMoney(deps, ctx.orgId, after, now);
        return mine(ctx, req.params.bookingId);
      },
    );
  };
