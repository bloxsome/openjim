import { z } from 'zod';
import { id } from './primitives.js';

const name = z.string().trim().min(1).max(80);

/** A guardian acts for the children of the family. An adult has no rights over anyone. A child has no account. */
export const FamilyRole = z.enum(['guardian', 'adult', 'child']);

export const Family = z.object({
  id,
  /** Whose stored payment methods can pay for the others. Null when everyone pays for themselves. */
  payerId: id.nullable(),
  /** Guardians first, then other adults, then children. */
  people: z.array(z.object({ personId: id, firstName: z.string(), lastName: z.string(), role: FamilyRole, hasAccount: z.boolean() })),
});

/** Someone the gym knows already, or a new profile with nothing but a name. */
export const AddFamilyMemberBody = z.union([
  z.object({ personId: id, role: FamilyRole }),
  z.object({ newPerson: z.object({ firstName: name, lastName: name }), role: FamilyRole }),
]);
export const CreateFamilyBody = z.object({
  /** The person the family is started from, and who else is in it. */
  personId: id,
  role: FamilyRole,
  with: AddFamilyMemberBody,
});
export const SetFamilyRoleBody = z.object({ role: FamilyRole });
export const SetFamilyPayerBody = z.object({ payerId: id.nullable() });

export const MyFamily = z.object({
  /** The children I act for. Send the id of one as the `x-person-id` header to ask any of the /my routes about them. */
  children: z.array(z.object({ personId: id, firstName: z.string(), lastName: z.string() })),
  payer: z.object({ name: z.string(), isMe: z.boolean() }).nullable(),
});
