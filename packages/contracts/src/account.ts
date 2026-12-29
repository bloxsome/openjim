import { z } from 'zod';
import { id } from './primitives.js';

/** Something to be settled before an account can be deleted. The message says what, and what to do about it. */
export const DeletionBlocker = z.object({
  code: z.enum(['sole_owner', 'payment_pending', 'invoice_open', 'sole_guardian', 'pays_for_others', 'late_appointment']),
  message: z.string(),
});

/** What deleting the account does at one gym. */
export const DeletionAtGym = z.object({
  orgId: id,
  orgName: z.string(),
  /** Whether they have a profile as a member there, and whether they work there. */
  isMember: z.boolean(),
  isStaff: z.boolean(),
  blockers: z.array(DeletionBlocker),
  /** What ends at once. Memberships are named by their plan, and nothing paid for them is given back. */
  ends: z.object({
    memberships: z.array(z.string()),
    /** Booked classes to come, and places on a waitlist. */
    classes: z.number().int(),
    appointments: z.number().int(),
    paymentMethods: z.number().int(),
    /** Classes and appointments to come that they lead or give. These stay on the schedule and need someone else. */
    toTeach: z.number().int(),
  }),
  /** What the gym keeps. All but the signatures is kept without their name. */
  keeps: z.object({ invoices: z.number().int(), visits: z.number().int(), signatures: z.number().int() }),
});

export const AccountDeletion = z.object({
  /** False while there is a blocker at any gym. */
  canDelete: z.boolean(),
  /** Whether an email will confirm it. A server without a sender of its own cannot send one. */
  confirmationEmail: z.boolean(),
  gyms: z.array(DeletionAtGym),
});

export const DeleteAccountBody = z.object({ password: z.string().min(1).max(200) });
