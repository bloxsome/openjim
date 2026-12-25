import { api } from '@openjim/contracts';
import { z } from 'zod';
import type { AppDeps } from '../../app.js';
import type { OrgContext } from '../../auth.js';
import { assertPerson } from '../attendance.service.js';
import { addNote, changeNote, listNotes, removeNote } from './notes.js';
import type { App } from './staff.routes.js';

const PersonParams = z.object({ orgId: z.uuid(), personId: z.uuid() });
const NoteParams = PersonParams.extend({ noteId: z.uuid() });
const errors = { 400: api.ErrorResponse, 402: api.ErrorResponse, 403: api.ErrorResponse, 404: api.ErrorResponse, 409: api.ErrorResponse, 502: api.ErrorResponse };

const notes = '/orgs/:orgId/people/:personId/client-notes';
const authorOf = (ctx: OrgContext) => ({ orgId: ctx.orgId, userId: ctx.user.id });

export function clientNoteRoutes(app: App, { db, auth }: AppDeps): void {
  app.get(
    notes,
    {
      schema: {
        tags: ['appointments'],
        summary: 'My private notes about a client, newest first',
        description: 'Only whoever wrote a note can read it; owners cannot either.',
        params: PersonParams,
        response: { 200: z.array(api.ClientNote), ...errors },
      },
    },
    async (req) => {
      const ctx = await auth.orgContext(req, req.params.orgId, 'people.read');
      return db.withOrg(ctx.orgId, (tx) => listNotes(tx, authorOf(ctx), req.params.personId));
    },
  );

  app.post(
    notes,
    { schema: { tags: ['appointments'], summary: 'Write a private note about a client', params: PersonParams, body: api.CreateClientNoteBody, response: { 201: api.ClientNote, ...errors } } },
    async (req, reply) => {
      const ctx = await auth.orgContext(req, req.params.orgId, 'people.read');
      const note = await db.withOrg(ctx.orgId, async (tx) => {
        await assertPerson(tx, req.params.personId);
        return addNote(tx, authorOf(ctx), req.params.personId, req.body);
      });
      return reply.code(201).send(note);
    },
  );

  app.patch(
    `${notes}/:noteId`,
    { schema: { tags: ['appointments'], summary: 'Change a note I wrote', params: NoteParams, body: api.UpdateClientNoteBody, response: { 200: api.ClientNote, ...errors } } },
    async (req) => {
      const ctx = await auth.orgContext(req, req.params.orgId, 'people.read');
      return db.withOrg(ctx.orgId, (tx) => changeNote(tx, authorOf(ctx), req.params.personId, req.params.noteId, req.body.body));
    },
  );

  app.delete(
    `${notes}/:noteId`,
    { schema: { tags: ['appointments'], summary: 'Delete a note I wrote', params: NoteParams, response: { 204: z.null(), ...errors } } },
    async (req, reply) => {
      const ctx = await auth.orgContext(req, req.params.orgId, 'people.read');
      await db.withOrg(ctx.orgId, (tx) => removeNote(tx, authorOf(ctx), req.params.personId, req.params.noteId));
      return reply.code(204).send(null);
    },
  );
}
