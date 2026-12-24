import { api } from '@openjim/contracts';
import { and, eq } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { AppDeps } from '../../app.js';
import type { Tx } from '../../db/client.js';
import { appointments, appointmentTypes, classSessions, locations, orgs, people } from '../../db/schema.js';
import { hashToken } from '../../lib/crypto.js';
import { HttpError, notFound } from '../../lib/errors.js';
import { checkInToAppointment } from '../appointments/booking.js';
import { moveMoney, type AfterCommit } from '../appointments/payment.js';
import { checkInToOpenGym, checkInToSession } from '../attendance.service.js';
import { identify } from './credentials.js';
import { currentKioskCode } from './gym-code.js';
import { createKioskAuth, findByNameAndPhone, KIOSK_COOKIE, liveVisit, openVisit, type KioskRow } from './kiosks.js';
import { checkinOptions } from './options.js';
import { getCheckinSettings } from './settings.js';

const errors = { 400: api.ErrorResponse, 401: api.ErrorResponse, 403: api.ErrorResponse, 404: api.ErrorResponse, 409: api.ErrorResponse };

/** The refusals of a check-in as a public screen may show them: what to do, never that someone owes money or has run out. */
function forPublicScreen(err: unknown): unknown {
  if (!(err instanceof HttpError)) return err;
  switch (err.code) {
    case 'waiver_required':
      return new HttpError(403, 'waiver_required', 'There is a form to sign first. Sign it in the app or ask at the front desk');
    case 'no_membership':
    case 'no_credits':
    case 'past_due':
      return new HttpError(403, 'see_front_desk', 'Please see the front desk');
    default:
      return err;
  }
}

/** What a kiosk may do. It is a device with its own token, not a person: these routes accept nothing else, and nothing else accepts the token. */
export const kioskRoutes =
  (deps: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    const { db, auth, config } = deps;
    const kioskAuth = createKioskAuth(db, config);
    // Per device: everything in a gym usually comes from one address.
    const limit = (max: number) => ({
      rateLimit: {
        max,
        timeWindow: '1 minute',
        keyGenerator: (req: FastifyRequest) => (req.cookies[KIOSK_COOKIE] ? hashToken(req.cookies[KIOSK_COOKIE]) : req.ip),
      },
    });
    const tags = ['kiosk'];

    async function visitView(tx: Tx, kiosk: KioskRow, visit: { id: string; personId: string }, now: Date) {
      const settings = await getCheckinSettings(tx);
      const [person] = await tx.select({ firstName: people.firstName }).from(people).where(eq(people.id, visit.personId));
      return {
        visitId: visit.id,
        firstName: person!.firstName,
        options: await checkinOptions(tx, visit.personId, kiosk.locationId, settings, now),
        openGym: settings.kioskOpenGym,
      };
    }

    app.post(
      '/kiosk/pair',
      {
        config: { rateLimit: { max: config.authRateLimitPerMinute, timeWindow: '1 minute' } },
        schema: {
          tags,
          summary: 'Turn this browser into a kiosk with a pairing code',
          description:
            'The code comes from the settings of the gym and works once. The answer sets a cookie that only the kiosk routes accept. A staff member signed in on the same browser is signed out, so that the tablet does not stand there with their access.',
          body: api.PairKioskBody,
          response: { 200: api.KioskStatus, ...errors },
        },
      },
      async (req, reply) => {
        const kiosk = await kioskAuth.pair(req.body.code, reply);
        const staff = await auth.authenticate(req).catch(() => undefined);
        if (staff?.via === 'cookie') await auth.destroySession(staff.sessionId, reply);
        return status(kiosk);
      },
    );

    const status = (kiosk: KioskRow) =>
      db.withOrg(kiosk.orgId, async (tx) => {
        const settings = await getCheckinSettings(tx);
        const [org] = await tx.select({ name: orgs.name }).from(orgs);
        const [location] = await tx.select().from(locations).where(eq(locations.id, kiosk.locationId));
        const asksForCode = settings.appCheckin === 'gym_code' || settings.appCheckin === 'kiosk_code';
        const code = asksForCode ? await currentKioskCode(tx, kiosk.orgId, kiosk.locationId, new Date()) : null;
        return {
          gymName: org!.name,
          locationName: location!.name,
          timezone: location!.timezone,
          lookup: settings.kioskLookup,
          gymCode: code ? { code, url: `${config.publicWebUrl}/check-in#${code}` } : null,
        };
      });

    app.get(
      '/kiosk',
      {
        schema: {
          tags,
          summary: 'What this kiosk shows while it waits',
          description: 'Ask every few seconds: it tells whether the kiosk is still connected and paired, and carries the current code for members who check in with their phone.',
          response: { 200: api.KioskStatus, ...errors },
        },
      },
      async (req, reply) => status(await kioskAuth.authenticate(req, reply)),
    );

    app.post(
      '/kiosk/scan',
      {
        config: limit(60),
        schema: {
          tags,
          summary: 'Identify someone by what was scanned',
          description:
            'A code from the member app, or the value of a card, key tag or NFC tag. Refused with `code_unknown`, `code_expired`, `code_used` or `code_revoked` (403). A member code works once; repeating a request with the same `requestId` gives the same answer.',
          body: api.KioskScanBody,
          response: { 200: api.KioskVisit, ...errors },
        },
      },
      async (req, reply) => {
        const kiosk = await kioskAuth.authenticate(req, reply);
        const now = new Date();
        return db.withOrg(kiosk.orgId, async (tx) =>
          visitView(tx, kiosk, await openVisit(tx, kiosk, req.body.requestId, now, () => identify(tx, kiosk.orgId, req.body.value, now)), now),
        );
      },
    );

    app.post(
      '/kiosk/lookup',
      {
        config: limit(10),
        schema: {
          tags,
          summary: 'Identify someone by name and phone number',
          description:
            'Needs a whole first, last or full name and the last four digits of the phone number. Never lists or suggests anyone: `person_not_found` (404) unless exactly one person matches, `name_ambiguous` (409) if several do.',
          body: api.KioskLookupBody,
          response: { 200: api.KioskVisit, ...errors },
        },
      },
      async (req, reply) => {
        const kiosk = await kioskAuth.authenticate(req, reply);
        const { name, phoneDigits, requestId } = req.body;
        const now = new Date();
        return db.withOrg(kiosk.orgId, async (tx) => {
          if (!(await getCheckinSettings(tx)).kioskLookup) throw new HttpError(403, 'lookup_off', 'Scan your code, or check in at the front desk');
          return visitView(tx, kiosk, await openVisit(tx, kiosk, requestId, now, () => findByNameAndPhone(tx, name, phoneDigits)), now);
        });
      },
    );

    app.post(
      '/kiosk/checkins',
      {
        config: limit(60),
        schema: {
          tags,
          summary: 'Check in the person who was just identified',
          description:
            'To a class at this kiosk’s location, booking a free spot first if need be, to an appointment there, or to open gym. The rules are those of every check-in, but refusals over membership or payment all read `see_front_desk` (403), because the screen is public.',
          body: api.KioskCheckinBody,
          response: { 200: api.KioskCheckin, ...errors },
        },
      },
      async (req, reply) => {
        const kiosk = await kioskAuth.authenticate(req, reply);
        const now = new Date();
        const { visitId, sessionId, appointmentId } = req.body;
        let after: AfterCommit = {};
        try {
          const answered = await db.withOrg(kiosk.orgId, async (tx) => {
            const { personId } = await liveVisit(tx, kiosk, visitId, now);
            const settings = await getCheckinSettings(tx);
            const ctx = { method: 'kiosk' as const, settings, now };
            const [person] = await tx.select({ firstName: people.firstName }).from(people).where(eq(people.id, personId));
            const answer = ({ checkin, created }: Awaited<ReturnType<typeof checkInToSession>>, session?: { name: string; startsAt: Date }) => ({
              firstName: person!.firstName,
              className: session?.name ?? null,
              startsAt: session?.startsAt.toISOString() ?? null,
              alreadyCheckedIn: !created,
              seeFrontDesk: created && checkin.problems.length > 0,
            });
            if (appointmentId !== null) {
              const [appointment] = await tx
                .select({ name: appointmentTypes.name, startsAt: appointments.startsAt })
                .from(appointments)
                .innerJoin(appointmentTypes, eq(appointmentTypes.id, appointments.typeId))
                .where(and(eq(appointments.id, appointmentId), eq(appointments.locationId, kiosk.locationId)));
              if (!appointment) throw notFound('Appointment not found');
              const result = await checkInToAppointment(tx, appointmentId, personId, { ...ctx, selfService: true });
              after = result;
              return answer(result, appointment);
            }
            if (sessionId === null) {
              if (!settings.kioskOpenGym) throw new HttpError(403, 'open_gym_off', 'Open gym is not offered here. Choose a class');
              return answer(await checkInToOpenGym(tx, kiosk.orgId, personId, kiosk.locationId, ctx));
            }
            const [session] = await tx
              .select({ name: classSessions.name, startsAt: classSessions.startsAt })
              .from(classSessions)
              .where(and(eq(classSessions.id, sessionId), eq(classSessions.locationId, kiosk.locationId)));
            if (!session) throw notFound('Class not found');
            return answer(await checkInToSession(tx, sessionId, personId, { ...ctx, selfService: true, walkIn: true }), session);
          });
          await moveMoney(deps, kiosk.orgId, after, now);
          return answered;
        } catch (err) {
          throw forPublicScreen(err);
        }
      },
    );
  };
