import { api } from '@openjim/contracts';
import { and, asc, eq, ilike, or, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppDeps } from '../app.js';
import { orgs, people, signatures, users } from '../db/schema.js';
import { emit } from '../events/outbox.js';
import { hashPassword, hashToken, newSessionToken, verifyPassword } from '../lib/crypto.js';
import { conflict, notFound, unauthorized } from '../lib/errors.js';
import { isUniqueViolation } from '../lib/pg.js';
import { queueVerification, signIn } from './accounts.service.js';
import { listSignatures } from './documents.routes.js';
import { placeInFamily } from './families/relations.js';
import { inviteEmail } from './invites.routes.js';
import { leadCreated, statusChanged } from './leads/pipeline.js';

type PersonRow = typeof people.$inferSelect;

export const toPerson = (p: PersonRow) => ({
  id: p.id,
  orgId: p.orgId,
  firstName: p.firstName,
  lastName: p.lastName,
  email: p.email,
  phone: p.phone,
  status: p.status,
  notes: p.notes,
  hasAccount: p.userId !== null,
  createdAt: p.createdAt.toISOString(),
});

const OrgParams = z.object({ orgId: z.uuid() });
const PersonParams = OrgParams.extend({ personId: z.uuid() });
const SlugParams = z.object({ slug: z.string().min(1).max(200) });
const errors = { 403: api.ErrorResponse, 404: api.ErrorResponse };
const INVITE_NEEDED = 'This gym already has a profile for this email. Ask the gym for an invite to finish signing up.';
const INVITE_TTL_DAYS = 14;

/** What members may change about themselves; email, status and notes belong to staff. */
const UpdateMyProfileBody = z.object({
  firstName: z.string().min(1).max(80).optional(),
  lastName: z.string().min(1).max(80).optional(),
  phone: z.string().max(40).optional(),
});

/** Drop keys the request left out, so an update only touches what was sent. */
function defined<T extends object>(values: T): Partial<T> {
  return Object.fromEntries(Object.entries(values).filter(([, v]) => v !== undefined)) as Partial<T>;
}

const DUPLICATE_EMAIL = 'Someone at this gym already has this email';

export const peopleRoutes =
  ({ db, auth, config, messenger, limitGuesses }: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    const authLimit = { rateLimit: { max: config.authRateLimitPerMinute, timeWindow: '1 minute' } };

    // Staff -----------------------------------------------------------------

    app.get(
      '/orgs/:orgId/people',
      {
        schema: {
          tags: ['people'],
          summary: 'List and search members and leads',
          params: OrgParams,
          querystring: api.ListPeopleQuery,
          response: { 200: z.array(api.Person), ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'people.read');
        const { status, limit, offset } = req.query;
        const q = req.query.q?.trim();
        // Escape LIKE wildcards so a search for "50%" or "a_b" matches those characters literally.
        const pattern = q ? `%${q.replace(/[\\%_]/g, '\\$&')}%` : undefined;
        const rows = await db.withOrg(ctx.orgId, (tx) =>
          tx
            .select()
            .from(people)
            .where(
              and(
                status ? eq(people.status, status) : undefined,
                pattern
                  ? or(
                      ilike(people.firstName, pattern),
                      ilike(people.lastName, pattern),
                      ilike(people.email, pattern),
                      sql`${people.firstName} || ' ' || ${people.lastName} ilike ${pattern}`,
                    )
                  : undefined,
              ),
            )
            .orderBy(asc(people.lastName), asc(people.firstName), asc(people.id))
            .limit(limit)
            .offset(offset),
        );
        return rows.map(toPerson);
      },
    );

    app.post(
      '/orgs/:orgId/people',
      {
        schema: {
          tags: ['people'],
          summary: 'Create a member or lead profile',
          params: OrgParams,
          body: api.CreatePersonBody,
          response: { 201: api.Person, 409: api.ErrorResponse, ...errors },
        },
      },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'people.manage');
        try {
          const person = await db.withOrg(ctx.orgId, async (tx) => {
            const [person] = await tx.insert(people).values({ orgId: ctx.orgId, ...req.body }).returning();
            await emit(tx, ctx.orgId, 'person.created', { personId: person!.id, status: person!.status });
            await leadCreated(tx, person!);
            return person!;
          });
          return reply.code(201).send(toPerson(person));
        } catch (err) {
          if (isUniqueViolation(err)) throw conflict(DUPLICATE_EMAIL);
          throw err;
        }
      },
    );

    app.get(
      '/orgs/:orgId/people/:personId',
      { schema: { tags: ['people'], summary: 'Get a profile', params: PersonParams, response: { 200: api.Person, ...errors } } },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'people.read');
        const [person] = await db.withOrg(ctx.orgId, (tx) => tx.select().from(people).where(eq(people.id, req.params.personId)));
        if (!person) throw notFound('Person not found');
        return toPerson(person);
      },
    );

    app.patch(
      '/orgs/:orgId/people/:personId',
      {
        schema: {
          tags: ['people'],
          summary: 'Update a profile',
          params: PersonParams,
          body: api.UpdatePersonBody,
          response: { 200: api.Person, 409: api.ErrorResponse, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'people.manage');
        const changes = defined(req.body);
        try {
          const person = await db.withOrg(ctx.orgId, async (tx) => {
            const [current] = await tx.select().from(people).where(eq(people.id, req.params.personId)).for('update');
            if (!current) throw notFound('Person not found');
            if (Object.keys(changes).length === 0) return current;
            // An invite went to the earlier address, which may have been someone else's.
            const readdressed = changes.email !== undefined && changes.email?.toLowerCase() !== current.email?.toLowerCase();
            const [person] = await tx
              .update(people)
              .set({ ...changes, ...(readdressed ? { inviteCodeHash: null, inviteExpiresAt: null } : {}) })
              .where(eq(people.id, current.id))
              .returning();
            await emit(tx, ctx.orgId, 'person.updated', { personId: person!.id, status: person!.status });
            await statusChanged(tx, current, person!, ctx.user.id);
            return person!;
          });
          return toPerson(person);
        } catch (err) {
          if (isUniqueViolation(err)) throw conflict(DUPLICATE_EMAIL);
          throw err;
        }
      },
    );

    app.get(
      '/orgs/:orgId/people/:personId/signatures',
      {
        schema: {
          tags: ['people'],
          summary: 'Documents a person has signed',
          params: PersonParams,
          response: { 200: z.array(api.Signature), ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'people.read');
        return db.withOrg(ctx.orgId, async (tx) => {
          const [person] = await tx.select({ id: people.id }).from(people).where(eq(people.id, req.params.personId));
          if (!person) throw notFound('Person not found');
          return listSignatures(tx, eq(signatures.personId, person.id));
        });
      },
    );

    // Public ----------------------------------------------------------------

    app.post(
      '/orgs/:orgId/people/:personId/invite',
      {
        schema: {
          tags: ['people'],
          summary: 'Invite a member to create their account',
          description:
            'Emails a link with a one-time code that lets the member create their account and take over this profile, ' +
            'and returns both so staff can pass them on. Issuing a new code replaces the old one.',
          params: PersonParams,
          response: { 201: api.PersonInvite, 409: api.ErrorResponse, ...errors },
        },
      },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'people.manage');
        const { token, tokenHash } = newSessionToken();
        const expiresAt = new Date(Date.now() + INVITE_TTL_DAYS * 86_400_000);
        const issued = await db.withOrg(ctx.orgId, async (tx) => {
          const [person] = await tx.select().from(people).where(eq(people.id, req.params.personId)).for('update');
          if (!person) throw notFound();
          if (person.userId) throw conflict('This person already has an account');
          if ((await placeInFamily(tx, person.id))?.role === 'child') throw conflict(`${person.firstName} is a child in a family. Make them an adult there before you invite them to an account`);
          if (!person.email) throw conflict('Add an email address to this profile first');
          await tx.update(people).set({ inviteCodeHash: tokenHash, inviteExpiresAt: expiresAt }).where(eq(people.id, person.id));
          const [org] = await tx.select({ slug: orgs.slug }).from(orgs);
          const url = `${config.publicWebUrl}/join/${encodeURIComponent(org!.slug)}?${new URLSearchParams({ code: token, email: person.email })}`;
          const message = await messenger.enqueue(tx, ctx.orgId, {
            template: { key: 'person.invite' },
            personId: person.id,
            data: { link: { url, expires: `${INVITE_TTL_DAYS} days` } },
            key: `person.invite:${tokenHash}`,
            sentByUserId: ctx.user.id,
          });
          return { url, emailed: inviteEmail(message) };
        });
        return reply.code(201).send({ code: token, expiresAt: expiresAt.toISOString(), ...issued });
      },
    );

    app.get(
      '/public/orgs/:slug',
      {
        config: authLimit,
        schema: {
          tags: ['public'],
          summary: "A gym's public details, for its sign-up page",
          params: SlugParams,
          response: { 200: api.PublicOrg, 404: api.ErrorResponse },
        },
      },
      async (req) => {
        const [org] = await db.system.select({ id: orgs.id, name: orgs.name, slug: orgs.slug }).from(orgs).where(eq(orgs.slug, req.params.slug));
        if (!org) throw notFound('Gym not found');
        return org;
      },
    );

    app.post(
      '/public/orgs/:slug/join',
      {
        config: authLimit,
        schema: {
          tags: ['public'],
          summary: 'Join a gym as a member',
          description:
            'Creates an account and a profile at this gym. Someone who already has an account joins with its password, ' +
            'and a profile staff already created for this email can be claimed with the invite code staff issued for it.',
          params: SlugParams,
          body: api.JoinBody,
          response: { 201: api.SessionResponse, 401: api.ErrorResponse, 404: api.ErrorResponse, 409: api.ErrorResponse },
        },
      },
      async (req, reply) => {
        const { email, password, firstName, lastName, inviteCode, marketingOptIn } = req.body;
        const [org] = await db.system.select({ id: orgs.id }).from(orgs).where(eq(orgs.slug, req.params.slug));
        if (!org) throw notFound('Gym not found');
        await limitGuesses(req, email);

        const [existing] = await db.system.select().from(users).where(sql`lower(${users.email}) = lower(${email})`);
        let passwordHash: string | undefined;
        if (existing) {
          // An existing account can only be attached to a gym by someone who can sign in to it.
          if (!(await verifyPassword(password, existing.passwordHash))) throw unauthorized('Incorrect email or password');
        } else {
          passwordHash = await hashPassword(password);
        }

        // Accounts are system data and the profile must appear together with the account, so this
        // runs as one system transaction; every people query below is filtered by org explicitly.
        let user;
        try {
          user = await db.system.transaction(async (tx) => {
            let user = existing;
            if (!user) {
              [user] = await tx.insert(users).values({ email, name: `${firstName} ${lastName}`, passwordHash }).returning();
              await queueVerification({ db, config, messenger }, tx, user!);
            }
            const userId = user!.id;
            // Not ticking the box is not a refusal, so only a yes is recorded.
            const recordOptIn = async (personId: string) => {
              if (!marketingOptIn) return;
              const yes = { category: 'marketing', granted: true } as const;
              await messenger.setConsent(tx, org.id, personId, [{ channel: 'email', ...yes }, { channel: 'sms', ...yes }], 'signup', { byUserId: userId });
            };

            const [own] = await tx.select({ id: people.id }).from(people).where(and(eq(people.orgId, org.id), eq(people.userId, userId)));
            if (own) {
              await recordOptIn(own.id);
              return user!;
            }

            const [byEmail] = await tx
              .select()
              .from(people)
              .where(and(eq(people.orgId, org.id), sql`lower(${people.email}) = lower(${email})`))
              .for('update');
            if (byEmail?.userId) throw conflict(DUPLICATE_EMAIL);
            if (byEmail) {
              // Knowing someone's email is not proof of being them: taking over a profile
              // staff created needs the one-time code staff issued for it.
              const valid =
                inviteCode !== undefined &&
                byEmail.inviteCodeHash === hashToken(inviteCode) &&
                byEmail.inviteExpiresAt !== null &&
                byEmail.inviteExpiresAt > new Date();
              if (!valid) throw conflict(INVITE_NEEDED);
              await tx.update(people).set({ userId, inviteCodeHash: null, inviteExpiresAt: null }).where(eq(people.id, byEmail.id));
              await emit(tx, org.id, 'person.updated', { personId: byEmail.id, status: byEmail.status });
              await recordOptIn(byEmail.id);
            } else {
              const [person] = await tx
                .insert(people)
                .values({ orgId: org.id, userId, firstName, lastName, email: user!.email, status: 'lead', leadSource: 'Sign-up page' })
                .returning();
              await emit(tx, org.id, 'person.created', { personId: person!.id, status: person!.status });
              await leadCreated(tx, person!);
              await recordOptIn(person!.id);
            }
            return user!;
          });
        } catch (err) {
          // Two sign-ups for the same email raced; the loser can retry and will take the existing-account path.
          if (isUniqueViolation(err)) throw conflict('An account with this email already exists');
          throw err;
        }

        return reply.code(201).send(await signIn(auth, user, reply));
      },
    );

    // Member-facing ---------------------------------------------------------

    const publicOrg = { id: orgs.id, name: orgs.name, slug: orgs.slug };

    app.get(
      '/my/orgs/:orgId/profile',
      { schema: { tags: ['my'], summary: 'My profile at a gym', params: OrgParams, response: { 200: api.MyProfile, 404: api.ErrorResponse } } },
      async (req) => {
        const ctx = await auth.personContext(req, req.params.orgId);
        return db.withOrg(ctx.orgId, async (tx) => {
          const [person] = await tx.select().from(people).where(eq(people.id, ctx.personId));
          const [org] = await tx.select(publicOrg).from(orgs);
          if (!person || !org) throw notFound();
          return { person: toPerson(person), org };
        });
      },
    );

    app.patch(
      '/my/orgs/:orgId/profile',
      {
        schema: {
          tags: ['my'],
          summary: 'Update my name or phone number',
          params: OrgParams,
          body: UpdateMyProfileBody,
          response: { 200: api.MyProfile, 404: api.ErrorResponse },
        },
      },
      async (req) => {
        const ctx = await auth.personContext(req, req.params.orgId);
        const changes = defined(req.body);
        return db.withOrg(ctx.orgId, async (tx) => {
          const [current] = await tx.select().from(people).where(eq(people.id, ctx.personId)).for('update');
          const [org] = await tx.select(publicOrg).from(orgs);
          if (!current || !org) throw notFound();
          if (Object.keys(changes).length === 0) return { person: toPerson(current), org };
          const [person] = await tx.update(people).set(changes).where(eq(people.id, current.id)).returning();
          await emit(tx, ctx.orgId, 'person.updated', { personId: person!.id, status: person!.status });
          return { person: toPerson(person!), org };
        });
      },
    );
  };
