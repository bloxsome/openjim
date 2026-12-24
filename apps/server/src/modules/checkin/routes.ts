import { api } from '@openjim/contracts';
import { asc, eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppDeps } from '../../app.js';
import type { Tx } from '../../db/client.js';
import { kiosks, locations, people } from '../../db/schema.js';
import { notFound } from '../../lib/errors.js';
import { assertPerson } from '../attendance.service.js';
import { assertStillGuardian } from '../families/relations.js';
import { assertLocation } from '../schedule.service.js';
import { addCredential, deviceCredential, identify, listCredentials, revokeCredential, toCredential } from './credentials.js';
import { currentPosterCode, replaceGymCodes } from './gym-code.js';
import { createKiosk, renameKiosk, renewPairingCode, revokeKiosk, toKiosk } from './kiosks.js';
import { checkinOptions } from './options.js';
import { getCheckinSettings, updateCheckinSettings } from './settings.js';

const OrgParams = z.object({ orgId: z.uuid() });
const PersonParams = OrgParams.extend({ personId: z.uuid() });
const KioskParams = OrgParams.extend({ kioskId: z.uuid() });
const LocationParams = OrgParams.extend({ locationId: z.uuid() });
const errors = { 400: api.ErrorResponse, 403: api.ErrorResponse, 404: api.ErrorResponse, 409: api.ErrorResponse };

export const checkinRoutes =
  ({ db, auth, config }: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    // Settings ---------------------------------------------------------------

    app.get(
      '/orgs/:orgId/checkin-settings',
      { schema: { tags: ['checkins'], summary: 'The rules for checking in', params: OrgParams, response: { 200: api.CheckinSettings, ...errors } } },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId);
        return db.withOrg(ctx.orgId, getCheckinSettings);
      },
    );

    app.patch(
      '/orgs/:orgId/checkin-settings',
      {
        schema: {
          tags: ['checkins'],
          summary: 'Change the rules for checking in',
          description: 'They apply to staff, kiosks and the app alike. Staff can set a refusal aside for one check-in, with a reason.',
          params: OrgParams,
          body: api.UpdateCheckinSettingsBody,
          response: { 200: api.CheckinSettings, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'checkin.manage');
        return db.withOrg(ctx.orgId, (tx) => updateCheckinSettings(tx, ctx.orgId, req.body));
      },
    );

    // The code of a location's poster ------------------------------------------

    const gymCode = (code: string) => ({ code, url: `${config.publicWebUrl}/check-in#${code}` });
    const knownLocation = async (tx: Tx, locationId: string) => {
      const [location] = await tx.select({ id: locations.id }).from(locations).where(eq(locations.id, locationId));
      if (!location) throw notFound('Location not found');
    };

    app.get(
      '/orgs/:orgId/locations/:locationId/gym-code',
      {
        schema: {
          tags: ['checkins'],
          summary: 'The code for a poster at this location',
          description: 'Members enter or scan it to check in with their phone, if the gym asks for a code.',
          params: LocationParams,
          response: { 200: api.GymCode, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'checkin.manage');
        return db.withOrg(ctx.orgId, async (tx) => {
          await knownLocation(tx, req.params.locationId);
          return gymCode(await currentPosterCode(tx, ctx.orgId, req.params.locationId));
        });
      },
    );

    app.post(
      '/orgs/:orgId/locations/:locationId/gym-code/replace',
      {
        schema: {
          tags: ['checkins'],
          summary: 'Replace the code of this location',
          description: 'Posters printed before stop working at once.',
          params: LocationParams,
          response: { 200: api.GymCode, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'checkin.manage');
        return db.withOrg(ctx.orgId, async (tx) => {
          await knownLocation(tx, req.params.locationId);
          return gymCode(await replaceGymCodes(tx, ctx.orgId, req.params.locationId));
        });
      },
    );

    // Kiosks -----------------------------------------------------------------

    app.get(
      '/orgs/:orgId/kiosks',
      { schema: { tags: ['kiosks'], summary: 'List kiosks', params: OrgParams, response: { 200: z.array(api.Kiosk), ...errors } } },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'checkin.manage');
        const rows = await db.withOrg(ctx.orgId, (tx) => tx.select().from(kiosks).orderBy(asc(kiosks.createdAt), asc(kiosks.id)));
        return rows.map(toKiosk);
      },
    );

    app.post(
      '/orgs/:orgId/kiosks',
      {
        schema: {
          tags: ['kiosks'],
          summary: 'Add a kiosk',
          description: 'Type the returned code on the tablet within 15 minutes. The tablet then has access of its own, limited to checking people in at this location.',
          params: OrgParams,
          body: api.CreateKioskBody,
          response: { 201: api.KioskWithCode, ...errors },
        },
      },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'checkin.manage');
        const kiosk = await db.withOrg(ctx.orgId, async (tx) => {
          await assertLocation(tx, req.body.locationId);
          return createKiosk(tx, ctx.orgId, req.body, new Date());
        });
        return reply.code(201).send(kiosk);
      },
    );

    app.patch(
      '/orgs/:orgId/kiosks/:kioskId',
      { schema: { tags: ['kiosks'], summary: 'Rename a kiosk', params: KioskParams, body: api.UpdateKioskBody, response: { 200: api.Kiosk, ...errors } } },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'checkin.manage');
        return toKiosk(await db.withOrg(ctx.orgId, (tx) => renameKiosk(tx, ctx.orgId, req.params.kioskId, req.body.name)));
      },
    );

    app.post(
      '/orgs/:orgId/kiosks/:kioskId/pairing-code',
      {
        schema: {
          tags: ['kiosks'],
          summary: 'Make a new pairing code for a kiosk',
          description: 'For another tablet, or one that was reset. The tablet paired before stops working once the code is used.',
          params: KioskParams,
          response: { 200: api.KioskWithCode, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'checkin.manage');
        return db.withOrg(ctx.orgId, (tx) => renewPairingCode(tx, req.params.kioskId, new Date()));
      },
    );

    app.delete(
      '/orgs/:orgId/kiosks/:kioskId',
      {
        schema: { tags: ['kiosks'], summary: 'Take away a kiosk’s access', description: 'Takes effect at once.', params: KioskParams, response: { 200: api.Kiosk, ...errors } },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'checkin.manage');
        return toKiosk(await db.withOrg(ctx.orgId, (tx) => revokeKiosk(tx, ctx.orgId, req.params.kioskId, new Date())));
      },
    );

    // Cards, tags and devices of a person ----------------------------------------

    app.get(
      '/orgs/:orgId/people/:personId/checkin-credentials',
      {
        schema: {
          tags: ['checkins'],
          summary: 'What a person can check in with',
          description: 'Cards and tags, and the devices that show codes for them.',
          params: PersonParams,
          response: { 200: z.array(api.CheckinCredential), ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'attendance.manage');
        const rows = await db.withOrg(ctx.orgId, async (tx) => {
          await assertPerson(tx, req.params.personId);
          return listCredentials(tx, req.params.personId, new Date());
        });
        return rows.map(toCredential);
      },
    );

    app.post(
      '/orgs/:orgId/people/:personId/checkin-credentials',
      {
        schema: {
          tags: ['checkins'],
          summary: 'Give a person a card or tag',
          description:
            'With the value the reader yields, or for a card code without one to have a number made up, which is returned this once. `credential_taken` (409) if someone at the gym already holds it.',
          params: PersonParams,
          body: api.CreateCheckinCredentialBody,
          response: { 201: api.CreatedCheckinCredential, ...errors },
        },
      },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'attendance.manage');
        const { row, generated } = await db.withOrg(ctx.orgId, async (tx) => {
          await assertPerson(tx, req.params.personId);
          return addCredential(tx, { orgId: ctx.orgId, personId: req.params.personId, userId: ctx.user.id }, req.body);
        });
        return reply.code(201).send({ ...toCredential(row), value: generated });
      },
    );

    app.delete(
      '/orgs/:orgId/checkin-credentials/:credentialId',
      {
        schema: {
          tags: ['checkins'],
          summary: 'Revoke a card, tag or device',
          description: 'Refused everywhere from now on. A device whose codes were revoked gets new ones only by signing in again.',
          params: OrgParams.extend({ credentialId: z.uuid() }),
          response: { 200: api.CheckinCredential, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'attendance.manage');
        return toCredential(await db.withOrg(ctx.orgId, (tx) => revokeCredential(tx, ctx.orgId, req.params.credentialId, new Date())));
      },
    );

    // The front desk ---------------------------------------------------------

    app.post(
      '/orgs/:orgId/checkins/scan',
      {
        config: { rateLimit: { max: 60, timeWindow: '1 minute', keyGenerator: auth.callerKey } },
        schema: {
          tags: ['checkins'],
          summary: 'Identify a person by a scanned code, card or tag',
          description: 'Refused with `code_unknown`, `code_expired`, `code_used` or `code_revoked` (403). Checks nobody in yet, but a code from the member app is used up by this.',
          params: OrgParams,
          body: api.ScanBody,
          response: { 200: api.ScannedPerson, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'attendance.manage');
        return db.withOrg(ctx.orgId, async (tx) => {
          const personId = await identify(tx, ctx.orgId, req.body.value, new Date());
          const [person] = await tx.select({ id: people.id, firstName: people.firstName, lastName: people.lastName }).from(people).where(eq(people.id, personId));
          return person!;
        });
      },
    );

    app.get(
      '/orgs/:orgId/people/:personId/checkin-options',
      {
        schema: {
          tags: ['checkins'],
          summary: 'Classes a person can check in to now',
          description: 'At one location: those they are booked into and those with a free spot, while check-in is open.',
          params: PersonParams,
          querystring: z.object({ locationId: z.uuid() }),
          response: { 200: z.array(api.CheckinOption), ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'attendance.manage');
        return db.withOrg(ctx.orgId, async (tx) => {
          await assertPerson(tx, req.params.personId);
          return checkinOptions(tx, req.params.personId, req.query.locationId, await getCheckinSettings(tx), new Date());
        });
      },
    );

    // Members ----------------------------------------------------------------

    app.get(
      '/my/orgs/:orgId/checkin-settings',
      {
        schema: {
          tags: ['my'],
          summary: 'Whether and when I can check myself in',
          params: OrgParams,
          response: { 200: api.MyCheckinSettings, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.personContext(req, req.params.orgId);
        return db.withOrg(ctx.orgId, getCheckinSettings);
      },
    );

    app.post(
      '/my/orgs/:orgId/checkin-code',
      {
        schema: {
          tags: ['my'],
          summary: 'What this device makes my check-in codes from',
          description:
            'Asking again on the same sign-in returns the same credential. It ends with the sign-in, or when staff revoke it (`code_revoked`, 403). Codes are then made on the device without a connection; see packages/checkin-code.',
          params: OrgParams,
          response: { 200: api.CheckinCodeCredential, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.personContext(req, req.params.orgId);
        const credential = await db.withOrg(ctx.orgId, async (tx) => {
          // The code outlives this request, so it must not be made just after they have lost the right to it.
          if (ctx.personId !== ctx.selfId) await assertStillGuardian(tx, ctx.orgId, ctx.selfId, ctx.personId);
          return deviceCredential(tx, ctx);
        });
        return { ...credential, serverTime: new Date().toISOString() };
      },
    );
  };
