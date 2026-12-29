import type { api } from '@openjim/contracts';
import { and, desc, eq, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { Tx } from '../../db/client.js';
import { clientNotes } from '../../db/schema.js';
import { conflict, notFound } from '../../lib/errors.js';
import { assertSameRequest, requestHash } from '../../lib/requests.js';

type NoteRow = typeof clientNotes.$inferSelect;
/** Notes are for whoever wrote them: every query here names the author, and there is no other way to read one. */
type Author = { orgId: string; userId: string };

const toNote = (n: NoteRow) => ({ id: n.id, body: n.body, createdAt: n.createdAt.toISOString(), updatedAt: n.updatedAt.toISOString() });

export async function listNotes(tx: Tx, author: Author, personId: string) {
  const rows = await tx
    .select()
    .from(clientNotes)
    .where(and(eq(clientNotes.authorUserId, author.userId), eq(clientNotes.personId, personId)))
    .orderBy(desc(clientNotes.createdAt))
    .limit(200);
  return rows.map(toNote);
}

export async function addNote(tx: Tx, author: Author, personId: string, { requestId, body }: z.infer<typeof api.CreateClientNoteBody>) {
  const hash = requestHash({ body });
  const [row] = await tx
    .insert(clientNotes)
    .values({ orgId: author.orgId, authorUserId: author.userId, personId, body, requestId, requestHash: hash })
    .onConflictDoNothing({ target: [clientNotes.orgId, clientNotes.requestId] })
    .returning();
  if (row) return toNote(row);
  const [earlier] = await tx.select().from(clientNotes).where(and(eq(clientNotes.requestId, requestId), eq(clientNotes.authorUserId, author.userId), eq(clientNotes.personId, personId)));
  if (!earlier) throw conflict('This request id was already used for something else');
  assertSameRequest(earlier, hash);
  return toNote(earlier);
}

const mine = (author: Author, personId: string, noteId: string) => and(eq(clientNotes.id, noteId), eq(clientNotes.personId, personId), eq(clientNotes.authorUserId, author.userId));

export async function changeNote(tx: Tx, author: Author, personId: string, noteId: string, body: string) {
  const [row] = await tx.update(clientNotes).set({ body, updatedAt: sql`now()` }).where(mine(author, personId, noteId)).returning();
  if (!row) throw notFound('Note not found');
  return toNote(row);
}

export async function removeNote(tx: Tx, author: Author, personId: string, noteId: string): Promise<void> {
  const [row] = await tx.delete(clientNotes).where(mine(author, personId, noteId)).returning({ id: clientNotes.id });
  if (!row) throw notFound('Note not found');
}
