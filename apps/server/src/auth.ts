import { ALL_PERMISSIONS, type Permission } from '@openjim/contracts';
import { and, eq, gt, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Config } from './config.js';
import type { Database } from './db/client.js';
import { coachProfiles, orgMembers, orgs, people, roles, sessions, users } from './db/schema.js';
import { hashToken, newSessionToken } from './lib/crypto.js';
import { forbidden, notFound, tooMany, unauthorized } from './lib/errors.js';
import { isGuardianOf } from './modules/families/relations.js';
import { orgTimezoneOf } from './modules/timezone.js';

export const SESSION_COOKIE = 'oj_session';
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

interface AuthUser {
  id: string;
  email: string;
  name: string;
}

export interface AuthContext {
  user: AuthUser;
  sessionId: string;
  sessionExpiresAt: Date;
  /** How the session token arrived. Cookie-authenticated writes get an Origin check. */
  via: 'cookie' | 'bearer';
}

/** Names the child a guardian is acting for, on any /my route. Left out by everyone who acts for themselves. */
export const PERSON_HEADER = 'x-person-id';

/** A signed-in member of a gym (a person with an account), as opposed to staff. */
export interface PersonContext extends AuthContext {
  orgId: string;
  /** Whom the request is about: the member, or the child they act for. */
  personId: string;
  /** The member who is signed in. Payment methods and message preferences are always theirs. */
  selfId: string;
}

export interface OrgContext extends AuthContext {
  orgId: string;
  roleId: string;
  isOwner: boolean;
  permissions: Set<string>;
}

function readToken(req: FastifyRequest): { token: string; via: 'cookie' | 'bearer' } | undefined {
  const header = req.headers.authorization;
  if (header?.startsWith('Bearer ')) return { token: header.slice(7).trim(), via: 'bearer' };
  const cookie = req.cookies[SESSION_COOKIE];
  if (cookie) return { token: cookie, via: 'cookie' };
  return undefined;
}

export function createAuth(db: Database, config: Config) {
  const allowedOrigins = new Set(config.webOrigins);

  async function createSession(userId: string, reply: FastifyReply): Promise<string> {
    const { token, tokenHash } = newSessionToken();
    const expiresAt = new Date(Date.now() + config.sessionTtlDays * 86_400_000);
    await db.system.insert(sessions).values({ userId, tokenHash, expiresAt });
    reply.setCookie(SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: config.env === 'production',
      path: '/',
      expires: expiresAt,
    });
    return token;
  }

  async function destroySession(sessionId: string, reply: FastifyReply): Promise<void> {
    await db.system.delete(sessions).where(eq(sessions.id, sessionId));
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
  }

  /** Resolve the signed-in user or throw 401. */
  async function authenticate(req: FastifyRequest): Promise<AuthContext> {
    const found = readToken(req);
    if (!found) throw unauthorized();

    if (found.via === 'cookie' && !['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      // Browsers attach cookies automatically, so a write must come from our own web app.
      const origin = req.headers.origin;
      if (!origin || !allowedOrigins.has(origin)) throw forbidden('Cross-site request blocked');
    }

    const [row] = await db.system
      .select({ sessionId: sessions.id, expiresAt: sessions.expiresAt, id: users.id, email: users.email, name: users.name })
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .where(and(eq(sessions.tokenHash, hashToken(found.token)), gt(sessions.expiresAt, new Date())));
    if (!row) throw unauthorized();
    return { user: { id: row.id, email: row.email, name: row.name }, sessionId: row.sessionId, sessionExpiresAt: row.expiresAt, via: found.via };
  }

  /** For limits per account: everyone in a gym usually shares one address, and one account can sign in many times. */
  const callerKey = (req: FastifyRequest): Promise<string> => authenticate(req).then((ctx) => ctx.user.id, () => req.ip);

  async function membershipsOf(userId: string) {
    const rows = await db.system
      .select({ org: orgs, role: roles, coachId: coachProfiles.userId, timezone: orgTimezoneOf(sql`orgs.id`) })
      .from(orgMembers)
      .innerJoin(orgs, eq(orgs.id, orgMembers.orgId))
      .innerJoin(roles, eq(roles.id, orgMembers.roleId))
      .leftJoin(coachProfiles, and(eq(coachProfiles.orgId, orgMembers.orgId), eq(coachProfiles.userId, orgMembers.userId)))
      .where(eq(orgMembers.userId, userId));
    return rows.map(({ org, role, coachId, timezone }) => ({ org, role, permissions: effectivePermissions(role), coach: coachId !== null, timezone }));
  }

  /**
   * Resolve the caller's membership of `orgId` and check a permission.
   * A non-member gets 404, so organization ids cannot be probed.
   */
  async function orgContext(req: FastifyRequest, orgId: string, permission?: Permission): Promise<OrgContext> {
    const auth = await authenticate(req);
    const [row] = await db.system
      .select({ role: roles })
      .from(orgMembers)
      .innerJoin(roles, eq(roles.id, orgMembers.roleId))
      .where(and(eq(orgMembers.orgId, orgId), eq(orgMembers.userId, auth.user.id)));
    if (!row) throw notFound('Organization not found');
    const permissions = new Set(effectivePermissions(row.role));
    if (permission && !permissions.has(permission)) throw forbidden();
    return { ...auth, orgId, roleId: row.role.id, isOwner: row.role.isOwner, permissions };
  }

  /** Gyms the user belongs to as a member. */
  async function memberOf(userId: string) {
    return db.system
      .select({ orgId: orgs.id, orgName: orgs.name, orgSlug: orgs.slug, personId: people.id, timezone: orgTimezoneOf(sql`orgs.id`), brandColor: orgs.brandColor })
      .from(people)
      .innerJoin(orgs, eq(orgs.id, people.orgId))
      .where(eq(people.userId, userId));
  }

  /**
   * Resolve the caller's own member profile in `orgId`, for the member-facing
   * /my routes, and whom they act for. This is the only place that decides
   * whether they may. Someone with no profile there gets 404, and so does
   * whoever names a person they are not a guardian of.
   */
  async function personContext(req: FastifyRequest, orgId: string): Promise<PersonContext> {
    const auth = await authenticate(req);
    const [row] = await db.system
      .select({ id: people.id })
      .from(people)
      .where(and(eq(people.orgId, orgId), eq(people.userId, auth.user.id)));
    if (!row) throw notFound('Organization not found');
    const about = req.headers[PERSON_HEADER] ?? row.id;
    if (about !== row.id && !(typeof about === 'string' && UUID.test(about) && (await isGuardianOf(db.system, orgId, row.id, about)))) throw notFound('Person not found');
    return { ...auth, orgId, personId: about, selfId: row.id };
  }

  return { createSession, destroySession, authenticate, callerKey, membershipsOf, memberOf, orgContext, personContext };
}

export type Auth = ReturnType<typeof createAuth>;

/** Counts a guess at the password of the account with this email, and refuses it once there were too many. */
export type GuessLimit = (req: FastifyRequest, email: string) => Promise<void>;

/**
 * Guesses at one account from many addresses, counted together for every form that takes a password. Roomier than the
 * limit per address, so that one stranger cannot keep someone out.
 */
export function createGuessLimit(app: FastifyInstance, config: Config): GuessLimit {
  const emails = new WeakMap<FastifyRequest, string>();
  const count = app.createRateLimit({ max: config.authRateLimitPerMinute * 5, timeWindow: '1 minute', keyGenerator: (req) => `password:${emails.get(req)}` });
  return async (req, email) => {
    emails.set(req, email.toLowerCase());
    const tries = await count(req);
    if (!tries.isAllowed && tries.isExceeded) throw tooMany();
  };
}

/** An owner role holds every permission, including ones added in later releases. */
export function effectivePermissions(role: { isOwner: boolean; permissions: string[] }): string[] {
  return role.isOwner ? [...ALL_PERMISSIONS] : role.permissions;
}
