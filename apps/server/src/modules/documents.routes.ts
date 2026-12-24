import { api } from '@openjim/contracts';
import { and, asc, desc, eq, sql, type SQL } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppDeps } from '../app.js';
import type { Tx } from '../db/client.js';
import { documents, documentVersions, people, signatures } from '../db/schema.js';
import { emit } from '../events/outbox.js';
import { conflict, notFound } from '../lib/errors.js';
import { guardiansOf, nameOf, placeInFamily, stillCounts } from './families/relations.js';

const OrgParams = z.object({ orgId: z.uuid() });
const DocumentParams = OrgParams.extend({ documentId: z.uuid() });
const errors = { 403: api.ErrorResponse, 404: api.ErrorResponse };

const documentColumns = {
  id: documents.id,
  orgId: documents.orgId,
  name: documents.name,
  required: documents.required,
  active: documents.active,
  version: documents.version,
  body: documentVersions.body,
};

/** Documents joined to the text of their current version. */
function selectDocuments(tx: Tx) {
  return tx
    .select(documentColumns)
    .from(documents)
    .innerJoin(documentVersions, and(eq(documentVersions.documentId, documents.id), eq(documentVersions.version, documents.version)));
}

/** Signatures with the document's name, newest first. Confined to the transaction's organization. */
export async function listSignatures(tx: Tx, where: SQL | undefined) {
  const rows = await tx
    .select({
      id: signatures.id,
      documentId: signatures.documentId,
      documentName: documents.name,
      version: signatures.version,
      personId: signatures.personId,
      personName: sql<string>`${people.firstName} || ' ' || ${people.lastName}`,
      signedName: signatures.signedName,
      byGuardian: signatures.byGuardian,
      guardianId: signatures.guardianId,
      signedAt: signatures.signedAt,
    })
    .from(signatures)
    .innerJoin(documents, eq(documents.id, signatures.documentId))
    .innerJoin(people, eq(people.id, signatures.personId))
    .where(where)
    .orderBy(desc(signatures.signedAt), asc(signatures.id));
  return rows.map((r) => ({ ...r, signedAt: r.signedAt.toISOString() }));
}

interface SignInput {
  orgId: string;
  documentId: string;
  personId: string;
  /** Who signs for a child. A child cannot sign, and nobody signs for anyone else. */
  guardianId?: string | undefined;
  signedName: string;
  version: number;
  /** Null for a lead who signs through the link sent to them. */
  signedByUserId: string | null;
  req: FastifyRequest;
}

/**
 * Record that a person agreed to the current version of a document.
 * Signing a version twice returns the first signature unchanged.
 */
export async function sign(tx: Tx, input: SignInput) {
  // The lock keeps a new version from being published between the check and the insert.
  const [document] = await tx.select().from(documents).where(eq(documents.id, input.documentId)).for('share');
  if (!document) throw notFound('Document not found');
  const [person] = await tx.select().from(people).where(eq(people.id, input.personId));
  if (!person) throw notFound('Person not found');
  const guardians = (await placeInFamily(tx, person.id, true))?.role === 'child' ? await guardiansOf(tx, input.orgId, person.id) : [];
  const guardian = guardians.find((g) => g.id === input.guardianId);
  if (guardians.length && !guardian) throw conflict(`${nameOf(person)} is a child, so a guardian signs: ${guardians.map(nameOf).join(' or ')}`);
  if (input.guardianId && !guardian) throw conflict(`${nameOf(person)} is not a child in a family and signs for themselves`);
  if (!document.active) throw conflict('This document is no longer in use');
  if (input.version !== document.version) throw conflict('This document has changed. Read the current version before signing.');

  const sameSignature = and(
    eq(signatures.documentId, document.id),
    eq(signatures.version, document.version),
    eq(signatures.personId, person.id),
    stillCounts,
  );
  const [earlier] = await listSignatures(tx, sameSignature);
  if (earlier) return { signature: earlier, created: false };
  const [inserted] = await tx
    .insert(signatures)
    .values({
      orgId: input.orgId,
      documentId: document.id,
      version: document.version,
      personId: person.id,
      guardianId: guardian?.id ?? null,
      byGuardian: guardian !== undefined,
      signedName: input.signedName,
      signedByUserId: input.signedByUserId,
      ip: input.req.ip,
      userAgent: input.req.headers['user-agent']?.slice(0, 500) ?? null,
    })
    .onConflictDoNothing()
    .returning({ id: signatures.id });
  if (inserted) {
    await emit(tx, input.orgId, 'document.signed', {
      signatureId: inserted.id,
      documentId: document.id,
      version: document.version,
      personId: person.id,
    });
  }
  const [signature] = await listSignatures(tx, sameSignature);
  return { signature: signature!, created: Boolean(inserted) };
}

export const documentRoutes =
  ({ db, auth }: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    // Staff -----------------------------------------------------------------

    app.get(
      '/orgs/:orgId/documents',
      { schema: { tags: ['documents'], summary: 'List documents', params: OrgParams, response: { 200: z.array(api.Document), ...errors } } },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId);
        return db.withOrg(ctx.orgId, (tx) => selectDocuments(tx).orderBy(asc(documents.name), asc(documents.id)));
      },
    );

    app.post(
      '/orgs/:orgId/documents',
      {
        schema: {
          tags: ['documents'],
          summary: 'Create a document for members to sign',
          params: OrgParams,
          body: api.CreateDocumentBody,
          response: { 201: api.Document, ...errors },
        },
      },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'document.manage');
        const document = await db.withOrg(ctx.orgId, async (tx) => {
          const [document] = await tx
            .insert(documents)
            .values({ orgId: ctx.orgId, name: req.body.name, required: req.body.required })
            .returning();
          await tx.insert(documentVersions).values({ orgId: ctx.orgId, documentId: document!.id, version: document!.version, body: req.body.body });
          await emit(tx, ctx.orgId, 'document.published', { documentId: document!.id, version: document!.version });
          return { ...document!, body: req.body.body };
        });
        return reply.code(201).send(document);
      },
    );

    app.patch(
      '/orgs/:orgId/documents/:documentId',
      {
        schema: {
          tags: ['documents'],
          summary: 'Update a document',
          description: 'Changing the body publishes a new version. Earlier versions and their signatures are kept, and members must sign again.',
          params: DocumentParams,
          body: api.UpdateDocumentBody,
          response: { 200: api.Document, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'document.manage');
        const { body, name, required, active } = req.body;
        return db.withOrg(ctx.orgId, async (tx) => {
          const [current] = await tx.select().from(documents).where(eq(documents.id, req.params.documentId)).for('update');
          if (!current) throw notFound('Document not found');
          const [published] = await tx
            .select({ body: documentVersions.body })
            .from(documentVersions)
            .where(and(eq(documentVersions.documentId, current.id), eq(documentVersions.version, current.version)));

          const publish = body !== undefined && body !== published!.body;
          const version = publish ? current.version + 1 : current.version;
          if (publish) await tx.insert(documentVersions).values({ orgId: ctx.orgId, documentId: current.id, version, body });

          const [document] = await tx
            .update(documents)
            .set({ name: name ?? current.name, required: required ?? current.required, active: active ?? current.active, version })
            .where(eq(documents.id, current.id))
            .returning();
          // Text that starts to be required is news to everyone who has not signed it, just like new text.
          const nowRequired = document!.required && document!.active && !(current.required && current.active);
          if (publish || nowRequired) await emit(tx, ctx.orgId, 'document.published', { documentId: current.id, version });
          return { ...document!, body: publish ? body : published!.body };
        });
      },
    );

    app.get(
      '/orgs/:orgId/documents/:documentId/signatures',
      {
        schema: {
          tags: ['documents'],
          summary: 'Everyone who has signed a document, across all its versions',
          params: DocumentParams,
          response: { 200: z.array(api.Signature), ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'document.manage');
        return db.withOrg(ctx.orgId, async (tx) => {
          const [document] = await tx.select({ id: documents.id }).from(documents).where(eq(documents.id, req.params.documentId));
          if (!document) throw notFound('Document not found');
          return listSignatures(tx, eq(signatures.documentId, document.id));
        });
      },
    );

    app.post(
      '/orgs/:orgId/people/:personId/documents/:documentId/sign',
      {
        schema: {
          tags: ['documents'],
          summary: 'Record a signature made in person',
          description: 'For a signature staff witnessed, such as on a front-desk tablet. The staff account is recorded with it.',
          params: DocumentParams.extend({ personId: z.uuid() }),
          body: api.StaffSignBody,
          response: { 200: api.Signature, 201: api.Signature, 409: api.ErrorResponse, ...errors },
        },
      },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'people.manage');
        const { signature, created } = await db.withOrg(ctx.orgId, (tx) =>
          sign(tx, {
            orgId: ctx.orgId,
            documentId: req.params.documentId,
            personId: req.params.personId,
            guardianId: req.body.guardianId,
            signedName: req.body.signedName,
            version: req.body.version,
            signedByUserId: ctx.user.id,
            req,
          }),
        );
        return reply.code(created ? 201 : 200).send(signature);
      },
    );

    // Member-facing ---------------------------------------------------------

    app.get(
      '/my/orgs/:orgId/documents',
      {
        schema: {
          tags: ['my'],
          summary: 'Documents this gym asks me to sign',
          params: OrgParams,
          response: { 200: z.array(api.MyDocument), 404: api.ErrorResponse },
        },
      },
      async (req) => {
        const ctx = await auth.personContext(req, req.params.orgId);
        const rows = await db.withOrg(ctx.orgId, (tx) =>
          tx
            .select({ ...documentColumns, signatureId: signatures.id })
            .from(documents)
            .innerJoin(documentVersions, and(eq(documentVersions.documentId, documents.id), eq(documentVersions.version, documents.version)))
            .leftJoin(
              signatures,
              and(eq(signatures.documentId, documents.id), eq(signatures.version, documents.version), eq(signatures.personId, ctx.personId), stillCounts),
            )
            .where(eq(documents.active, true))
            .orderBy(asc(documents.name), asc(documents.id)),
        );
        return rows.map(({ signatureId, ...document }) => ({ ...document, signed: signatureId !== null }));
      },
    );

    app.post(
      '/my/orgs/:orgId/documents/:documentId/sign',
      {
        schema: {
          tags: ['my'],
          summary: 'Sign the current version of a document',
          description: 'Returns 200 with the existing signature if this version was already signed.',
          params: DocumentParams,
          body: api.SignBody,
          response: { 200: api.Signature, 201: api.Signature, 404: api.ErrorResponse, 409: api.ErrorResponse },
        },
      },
      async (req, reply) => {
        const ctx = await auth.personContext(req, req.params.orgId);
        const { signature, created } = await db.withOrg(ctx.orgId, (tx) =>
          sign(tx, {
            orgId: ctx.orgId,
            documentId: req.params.documentId,
            personId: ctx.personId,
            guardianId: ctx.personId === ctx.selfId ? undefined : ctx.selfId,
            signedName: req.body.signedName,
            version: req.body.version,
            signedByUserId: ctx.user.id,
            req,
          }),
        );
        return reply.code(created ? 201 : 200).send(signature);
      },
    );
  };
