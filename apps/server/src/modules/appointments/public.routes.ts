import { api } from '@openjim/contracts';
import { and, eq, isNotNull, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppDeps } from '../../app.js';
import type { Tx } from '../../db/client.js';
import { appointmentBookings, orgs, people } from '../../db/schema.js';
import { emit } from '../../events/outbox.js';
import { newSessionToken } from '../../lib/crypto.js';
import { HttpError, notFound } from '../../lib/errors.js';
import { assertSameRequest, requestHash } from '../../lib/requests.js';
import { bookAppointment, cancelBooking } from './booking.js';
import { moveMoney } from './payment.js';
import { openSlots, toSlot } from './slots.js';
import { placeOf, rangeOf } from './staff.routes.js';
import { bookableTypes, getType, type TypeRow } from './types.js';
import { guestAppointment } from './views.js';

const SlugParams = z.object({ slug: z.string().min(1).max(200) });
const TokenParams = z.object({ token: z.string().min(20).max(100) });
const errors = { 400: api.ErrorResponse, 404: api.ErrorResponse, 409: api.ErrorResponse, 429: api.ErrorResponse };

/** Says the same whatever the reason: a stranger must not learn from it who is known here or what they have booked. */
const notOnline = () => new HttpError(409, 'not_online', 'We could not book this online. Please get in touch with the gym');

/**
 * Whoever has this email here, or a new lead. Typing an email proves nothing,
 * so an existing profile is left as it is and the answer does not say that there was one.
 */
async function findOrAddLead(tx: Tx, orgId: string, body: z.infer<typeof api.PublicBookAppointmentBody>): Promise<string> {
  const byEmail = () => tx.select({ id: people.id }).from(people).where(sql`lower(${people.email}) = lower(${body.email})`);
  const [known] = await byEmail();
  if (known) return known.id;
  const [added] = await tx
    .insert(people)
    .values({ orgId, firstName: body.firstName, lastName: body.lastName, email: body.email, phone: body.phone || null, status: 'lead' })
    .onConflictDoNothing()
    .returning();
  if (!added) return (await byEmail())[0]!.id;
  await emit(tx, orgId, 'person.created', { personId: added.id, status: added.status });
  return added.id;
}

/** Booked here in one hour or one day, across all visitors; far more than a gym gets. */
const MAX_PER_HOUR = 30;
const MAX_PER_DAY = 100;
/** Each sends a confirmation to an address that nobody has proved is theirs. */
const MAX_PER_ADDRESS = 3;

/**
 * Keeps a stranger from filling the coaches' week or someone's mailbox. Only bookings from this page count: refusing an
 * address for what its owner has booked otherwise would tell strangers about it.
 */
async function assertBelowLimits(tx: Tx, personId: string): Promise<void> {
  const [row] = await tx
    .select({
      day: sql<number>`count(*)::int`,
      hour: sql<number>`(count(*) filter (where ${appointmentBookings.createdAt} > now() - interval '1 hour'))::int`,
      address: sql<number>`(count(*) filter (where ${appointmentBookings.personId} = ${personId}))::int`,
    })
    .from(appointmentBookings)
    .where(and(isNotNull(appointmentBookings.guestToken), sql`${appointmentBookings.createdAt} > now() - interval '1 day'`));
  if (row!.hour >= MAX_PER_HOUR || row!.day >= MAX_PER_DAY) {
    throw new HttpError(429, 'rate_limited', 'We cannot take more bookings online right now. Try again later or contact the gym directly.');
  }
  if (row!.address >= MAX_PER_ADDRESS) throw notOnline();
}

async function publicType(tx: Tx, typeId: string): Promise<TypeRow> {
  const type = await getType(tx, typeId);
  if (!type.public || !type.active) throw notFound('Appointment type not found');
  return type;
}

/** Booking from the gym's link, without an account. What it costs is paid at the gym. */
export const publicAppointmentRoutes =
  (deps: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    const { db, config } = deps;
    const reading = { rateLimit: { max: config.authRateLimitPerMinute * 10, timeWindow: '1 minute' } };
    const writing = { rateLimit: { max: config.authRateLimitPerMinute, timeWindow: '1 minute' } };

    async function gym(slug: string) {
      const [org] = await db.system.select({ id: orgs.id, name: orgs.name }).from(orgs).where(eq(orgs.slug, slug));
      if (!org) throw notFound('Gym not found');
      return org;
    }

    app.get(
      '/public/orgs/:slug/appointment-types',
      {
        config: reading,
        schema: { tags: ['public'], summary: 'What anyone can book at a gym', params: SlugParams, response: { 200: api.PublicBooking, ...errors } },
      },
      async (req) => {
        const org = await gym(req.params.slug);
        const types = await db.withOrg(org.id, (tx) => bookableTypes(tx, { publicOnly: true }));
        return { gymName: org.name, types: types.map((t) => t.view) };
      },
    );

    app.get(
      '/public/orgs/:slug/appointment-types/:typeId/slots',
      {
        config: reading,
        schema: {
          tags: ['public'],
          summary: 'Free times for a type anyone can book',
          description: 'At most 31 days at a time.',
          params: SlugParams.extend({ typeId: z.uuid() }),
          querystring: api.AppointmentSlotsQuery,
          response: { 200: z.array(api.AppointmentSlot), ...errors },
        },
      },
      async (req) => {
        const org = await gym(req.params.slug);
        return db.withOrg(org.id, async (tx) => (await openSlots(tx, await publicType(tx, req.params.typeId), rangeOf(req.query), { now: new Date() })).map(toSlot));
      },
    );

    app.post(
      '/public/orgs/:slug/appointments',
      {
        config: writing,
        schema: {
          tags: ['public'],
          summary: 'Book an appointment without an account',
          description:
            'Someone the gym does not know yet becomes a lead. A price is paid at the gym. `token` opens the booking again, and is in the email that confirms it. Refused with `slot_taken` (409) when someone was faster, and `not_online` (409) when the gym has to help.',
          params: SlugParams,
          body: api.PublicBookAppointmentBody,
          response: { 201: api.GuestBooking, ...errors },
        },
      },
      async (req, reply) => {
        const org = await gym(req.params.slug);
        const now = new Date();
        const { requestId, ...sent } = req.body;
        const { typeId } = sent;
        const token = await db.withOrg(org.id, async (tx) => {
          const [repeated] = await tx.select().from(appointmentBookings).where(eq(appointmentBookings.requestId, requestId));
          if (repeated) {
            // Only a booking made here: the id of anyone else's opens nothing.
            if (!repeated.guestToken) throw notOnline();
            assertSameRequest(repeated, requestHash(sent));
            return repeated.guestToken;
          }
          const type = await publicType(tx, typeId);
          if (type.priceAmount === null) throw notOnline();
          // Bookings from here take turns, which keeps the limits exact.
          await tx.select({ id: orgs.id }).from(orgs).for('no key update');
          const personId = await findOrAddLead(tx, org.id, req.body);
          await assertBelowLimits(tx, personId);
          const { booking } = await bookAppointment(
            tx,
            { requestId, typeId, personId, payment: { type: 'later' }, ...placeOf(req.body), by: { kind: 'client' }, byUserId: null, guestToken: newSessionToken().token, sent },
            now,
          );
          return booking.guestToken!;
        });
        const view = await db.withOrg(org.id, (tx) => guestAppointment(tx, token, now));
        return reply.code(201).send({ ...view, token });
      },
    );

    /** The booking a link belongs to. Links do not name the gym, so this looks across all of them. */
    async function byToken(token: string) {
      const [found] = await db.system
        .select({ id: appointmentBookings.id, orgId: appointmentBookings.orgId, personId: appointmentBookings.personId })
        .from(appointmentBookings)
        .where(eq(appointmentBookings.guestToken, token));
      if (!found) throw notFound('This booking does not exist. Check the link in your email');
      return found;
    }

    app.get(
      '/public/appointments/:token',
      {
        // The address is a secret, and requests are logged with their address below this level.
        logLevel: 'warn',
        config: reading,
        schema: { tags: ['public'], summary: 'A booking made without an account', params: TokenParams, response: { 200: api.GuestAppointment, ...errors } },
      },
      async (req) => {
        const found = await byToken(req.params.token);
        return db.withOrg(found.orgId, (tx) => guestAppointment(tx, req.params.token, new Date()));
      },
    );

    app.post(
      '/public/appointments/:token/cancel',
      {
        logLevel: 'warn',
        config: writing,
        schema: { tags: ['public'], summary: 'Cancel a booking made without an account', params: TokenParams, response: { 200: api.GuestAppointment, ...errors } },
      },
      async (req) => {
        const { id, orgId, personId } = await byToken(req.params.token);
        const now = new Date();
        const after = await db.withOrg(orgId, (tx) => cancelBooking(tx, id, { kind: 'client', personId, userId: null }, { applyPolicy: true }, now));
        await moveMoney(deps, orgId, after, now);
        return db.withOrg(orgId, (tx) => guestAppointment(tx, req.params.token, now));
      },
    );
  };
