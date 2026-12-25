import { api } from '@openjim/contracts';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppDeps } from '../../app.js';
import type { Database, Tx } from '../../db/client.js';
import { forbidden } from '../../lib/errors.js';
import { requirePerson } from '../billing/person.js';
import { addMember, createFamily, familyOf, familyView, myFamily, removeMember, setPayer, setRole } from './families.service.js';

const OrgParams = z.object({ orgId: z.uuid() });
const FamilyParams = OrgParams.extend({ familyId: z.uuid() });
const MemberParams = FamilyParams.extend({ personId: z.uuid() });
const errors = { 403: api.ErrorResponse, 404: api.ErrorResponse, 409: api.ErrorResponse };
const tags = ['families'];

const changed = (db: Database, orgId: string, familyId: string, change: (tx: Tx) => Promise<void>) =>
  db.withOrg(orgId, async (tx) => {
    await change(tx);
    return familyView(tx, familyId);
  });

export const familyRoutes =
  ({ db, auth }: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    app.get(
      '/orgs/:orgId/people/:personId/family',
      {
        schema: {
          tags,
          summary: 'The family a person is in',
          description: 'Null when they are in none. A person is in one family at a time.',
          params: OrgParams.extend({ personId: z.uuid() }),
          response: { 200: api.Family.nullable(), ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'people.read');
        return db.withOrg(ctx.orgId, async (tx) => {
          await requirePerson(tx, req.params.personId);
          return familyOf(tx, req.params.personId);
        });
      },
    );

    app.post(
      '/orgs/:orgId/families',
      {
        schema: {
          tags,
          summary: 'Link two people into a family',
          description: 'The second can be a new profile, for a child with nothing but a name. A family with a child needs a guardian.',
          params: OrgParams,
          body: api.CreateFamilyBody,
          response: { 201: api.Family, ...errors },
        },
      },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'people.manage');
        const family = await db.withOrg(ctx.orgId, async (tx) => familyView(tx, await createFamily(tx, ctx.orgId, req.body)));
        return reply.code(201).send(family);
      },
    );

    app.post(
      '/orgs/:orgId/families/:familyId/members',
      { schema: { tags, summary: 'Add someone to a family', params: FamilyParams, body: api.AddFamilyMemberBody, response: { 201: api.Family, ...errors } } },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'people.manage');
        return reply.code(201).send(await changed(db, ctx.orgId, req.params.familyId, (tx) => addMember(tx, req.params.familyId, req.body)));
      },
    );

    app.patch(
      '/orgs/:orgId/families/:familyId/members/:personId',
      {
        schema: {
          tags,
          summary: 'Change what someone is in their family',
          description: 'A child who becomes an adult signs for themselves from then on and can be invited to an account. Their memberships are paid as before.',
          params: MemberParams,
          body: api.SetFamilyRoleBody,
          response: { 200: api.Family, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'people.manage');
        const { familyId, personId } = req.params;
        return changed(db, ctx.orgId, familyId, (tx) => setRole(tx, familyId, personId, req.body.role));
      },
    );

    app.delete(
      '/orgs/:orgId/families/:familyId/members/:personId',
      {
        schema: {
          tags,
          summary: 'Take someone out of their family',
          description:
            'Refused (409) while a membership of theirs is charged to the payer’s method, or of the others to theirs, and when a child would be left without a guardian. The last one left is in no family either.',
          params: MemberParams,
          response: { 204: z.null(), ...errors },
        },
      },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'people.manage');
        await db.withOrg(ctx.orgId, (tx) => removeMember(tx, req.params.familyId, req.params.personId));
        return reply.code(204).send(null);
      },
    );

    app.put(
      '/orgs/:orgId/families/:familyId/payer',
      {
        schema: {
          tags,
          summary: 'Choose who pays for a family',
          description:
            'Memberships that were charged to the previous payer move to the new one’s usual payment method, and the change is refused (409) if there is none. ' +
            'Since it decides whose card is charged, it needs the permission to manage billing as well.',
          params: FamilyParams,
          body: api.SetFamilyPayerBody,
          response: { 200: api.Family, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'people.manage');
        if (!ctx.permissions.has('billing.manage')) throw forbidden();
        const { familyId } = req.params;
        return changed(db, ctx.orgId, familyId, (tx) => setPayer(tx, familyId, req.body.payerId));
      },
    );

    app.get(
      '/my/orgs/:orgId/family',
      { schema: { tags: ['my'], summary: 'Whom I act for at this gym, and who pays for my family', params: OrgParams, response: { 200: api.MyFamily, 404: api.ErrorResponse } } },
      async (req) => {
        const ctx = await auth.personContext(req, req.params.orgId);
        return db.withOrg(ctx.orgId, (tx) => myFamily(tx, ctx.selfId));
      },
    );
  };
