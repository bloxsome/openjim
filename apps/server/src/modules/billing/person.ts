import { eq } from 'drizzle-orm';
import type { Tx } from '../../db/client.js';
import { people } from '../../db/schema.js';
import { notFound } from '../../lib/errors.js';

/** So that a list for someone who does not exist is a 404 rather than empty. */
export async function requirePerson(tx: Tx, personId: string): Promise<void> {
  const [person] = await tx.select({ id: people.id }).from(people).where(eq(people.id, personId));
  if (!person) throw notFound('Person not found');
}
