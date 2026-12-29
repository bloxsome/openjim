import { z } from 'zod';
import { brandColor, id, page } from './primitives.js';

export const PublicOrg = z.object({ id, name: z.string(), slug: z.string(), brandColor });

export const JoinBody = z.object({
  email: z.email().max(254),
  password: z.string().min(10).max(200),
  firstName: z.string().min(1).max(80),
  lastName: z.string().min(1).max(80),
  /** Needed only to claim a profile that staff already created for this email. */
  inviteCode: z.string().max(200).optional(),
  /** Ticked "send me news and offers" on the sign-up form. */
  marketingOptIn: z.boolean().optional(),
});

/** What happened to the invite email: on its way, or not sent and why. */
export const InviteEmail = z.object({ sent: z.boolean(), detail: z.string().nullable() });

export const PersonInvite = z.object({
  /** Shown once. Give it to the member; with it they can sign up and take over this profile. */
  code: z.string(),
  expiresAt: z.iso.datetime(),
  /** A link with the code in it, to pass on by hand when no email went out. */
  url: z.string(),
  emailed: InviteEmail,
});

// People --------------------------------------------------------------------

export const PersonStatus = z.enum(['lead', 'active', 'inactive']);

export const Person = z.object({
  id,
  orgId: id,
  firstName: z.string(),
  lastName: z.string(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  status: PersonStatus,
  notes: z.string().nullable(),
  /** True when this profile is linked to a sign-in account. */
  hasAccount: z.boolean(),
  createdAt: z.iso.datetime(),
  /** When they deleted their account. Their name is then a stand-in, and nothing about the profile can be changed. */
  deletedAt: z.iso.datetime().nullable(),
});

export const CreatePersonBody = z.object({
  firstName: z.string().min(1).max(80),
  lastName: z.string().min(1).max(80),
  email: z.email().max(254).optional(),
  phone: z.string().max(40).optional(),
  status: PersonStatus.default('lead'),
  notes: z.string().max(5000).optional(),
  /** Where a lead came from, e.g. "Walk-in". */
  leadSource: z.string().trim().min(1).max(60).optional(),
});
// `status` is redeclared without its default so that an update which omits it leaves it unchanged.
export const UpdatePersonBody = CreatePersonBody.partial().extend({ status: PersonStatus.optional() });
export const ListPeopleQuery = z.object({
  q: z.string().max(100).optional(),
  status: PersonStatus.optional(),
  ...page,
});
