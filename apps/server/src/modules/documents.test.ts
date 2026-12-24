import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { documentVersions, signatures } from '../db/schema.js';
import { addMemberWithAccount, addStaff, registerOwner, startHarness, type Actor, type Harness } from '../test/harness.js';

let h: Harness;

beforeAll(async () => {
  h = await startHarness();
});

afterAll(async () => {
  await h.close();
});

async function createDocument(actor: Actor, payload: Record<string, unknown> = { name: 'Liability waiver', body: 'I accept the risks.' }) {
  const res = await h.app.inject({ method: 'POST', url: `/v1/orgs/${actor.orgId}/documents`, headers: actor.headers, payload });
  expect(res.statusCode).toBe(201);
  return res.json();
}

const signAsMember = (member: Actor, documentId: string, payload: Record<string, unknown>) =>
  h.app.inject({
    method: 'POST',
    url: `/v1/my/orgs/${member.orgId}/documents/${documentId}/sign`,
    headers: { ...member.headers, 'user-agent': 'vitest-agent' },
    payload,
  });

const myDocuments = async (member: Actor) => {
  const res = await h.app.inject({ url: `/v1/my/orgs/${member.orgId}/documents`, headers: member.headers });
  expect(res.statusCode).toBe(200);
  return res.json();
};

async function eventsOf(orgId: string, type: string) {
  const res = await h.db.pool.query('select payload from outbox_events where org_id = $1 and type = $2 order by occurred_at', [orgId, type]);
  return res.rows.map((r) => r.payload);
}

/** Postgres error code, whether or not the driver error was wrapped by the query builder. */
const pgCode = (err: unknown) => (err as { code?: string }).code ?? (err as { cause?: { code?: string } }).cause?.code;
const INSUFFICIENT_PRIVILEGE = '42501';

describe('documents (staff)', () => {
  it('creates version 1 and lists documents with their current text', async () => {
    const owner = await registerOwner(h);
    const document = await createDocument(owner);
    expect(document).toMatchObject({ orgId: owner.orgId, name: 'Liability waiver', body: 'I accept the risks.', required: true, active: true, version: 1 });
    await createDocument(owner, { name: 'House rules', body: 'Wipe down the bars.', required: false });

    const coach = await addStaff(h, owner, 'Coach');
    const list = await h.app.inject({ url: `/v1/orgs/${owner.orgId}/documents`, headers: coach.headers });
    expect(list.statusCode).toBe(200);
    expect(list.json().map((d: { name: string; body: string; required: boolean }) => [d.name, d.body, d.required])).toEqual([
      ['House rules', 'Wipe down the bars.', false],
      ['Liability waiver', 'I accept the risks.', true],
    ]);
    expect(await eventsOf(owner.orgId, 'document.published')).toContainEqual({ documentId: document.id, version: 1 });
  });

  it('requires document.manage to create, edit and see signatures', async () => {
    const owner = await registerOwner(h);
    const desk = await addStaff(h, owner, 'Front desk');
    const document = await createDocument(owner);

    const create = await h.app.inject({ method: 'POST', url: `/v1/orgs/${owner.orgId}/documents`, headers: desk.headers, payload: { name: 'X', body: 'Y' } });
    expect(create.statusCode).toBe(403);
    const patch = await h.app.inject({ method: 'PATCH', url: `/v1/orgs/${owner.orgId}/documents/${document.id}`, headers: desk.headers, payload: { name: 'Z' } });
    expect(patch.statusCode).toBe(403);
    const sigs = await h.app.inject({ url: `/v1/orgs/${owner.orgId}/documents/${document.id}/signatures`, headers: desk.headers });
    expect(sigs.statusCode).toBe(403);
  });

  it('publishes a new version only when the text changes, keeping old versions and signatures', async () => {
    const owner = await registerOwner(h);
    const member = await addMemberWithAccount(h, owner.orgId);
    const document = await createDocument(owner);
    const url = `/v1/orgs/${owner.orgId}/documents/${document.id}`;

    const first = await signAsMember(member, document.id, { signedName: 'Mia Member', version: 1 });
    expect(first.statusCode).toBe(201);
    expect((await myDocuments(member))[0]).toMatchObject({ id: document.id, version: 1, signed: true });

    // Renaming, or sending the same text again, is not a new version.
    const renamed = await h.app.inject({ method: 'PATCH', url, headers: owner.headers, payload: { name: 'Waiver', body: 'I accept the risks.', required: false } });
    expect(renamed.statusCode).toBe(200);
    expect(renamed.json()).toMatchObject({ name: 'Waiver', required: false, version: 1, body: 'I accept the risks.' });
    expect((await myDocuments(member))[0].signed).toBe(true);

    const revised = await h.app.inject({ method: 'PATCH', url, headers: owner.headers, payload: { body: 'I accept the risks, including chalk dust.' } });
    expect(revised.statusCode).toBe(200);
    expect(revised.json()).toMatchObject({ name: 'Waiver', version: 2, body: 'I accept the risks, including chalk dust.' });

    const versions = await h.db.withOrg(owner.orgId, (tx) => tx.select().from(documentVersions).where(eq(documentVersions.documentId, document.id)));
    expect(versions.map((v) => [v.version, v.body]).sort()).toEqual([
      [1, 'I accept the risks.'],
      [2, 'I accept the risks, including chalk dust.'],
    ]);
    expect((await eventsOf(owner.orgId, 'document.published')).map((e) => e.version)).toEqual([1, 2]);

    // The old signature is still on record, but the member has not signed what is now current.
    const sigs = await h.app.inject({ url: `${url}/signatures`, headers: owner.headers });
    expect(sigs.json()).toEqual([
      { id: first.json().id, documentId: document.id, documentName: 'Waiver', personName: 'Mia Member', byGuardian: false, guardianId: null, version: 1, personId: member.personId, signedName: 'Mia Member', signedAt: expect.any(String) },
    ]);
    expect((await myDocuments(member))[0]).toMatchObject({ version: 2, signed: false, body: 'I accept the risks, including chalk dust.' });

    const second = await signAsMember(member, document.id, { signedName: 'Mia Member', version: 2 });
    expect(second.statusCode).toBe(201);
    const perPerson = await h.app.inject({ url: `/v1/orgs/${owner.orgId}/people/${member.personId}/signatures`, headers: owner.headers });
    expect(perPerson.json().map((s: { version: number }) => s.version).sort()).toEqual([1, 2]);
  });

  it("hides one gym's documents from another gym", async () => {
    const a = await registerOwner(h);
    const b = await registerOwner(h);
    const document = await createDocument(a);
    const memberB = await addMemberWithAccount(h, b.orgId);
    const personB = memberB.personId;

    expect((await h.app.inject({ url: `/v1/orgs/${b.orgId}/documents`, headers: b.headers })).json()).toEqual([]);
    const patch = await h.app.inject({ method: 'PATCH', url: `/v1/orgs/${b.orgId}/documents/${document.id}`, headers: b.headers, payload: { body: 'Hacked' } });
    expect(patch.statusCode).toBe(404);
    const sigs = await h.app.inject({ url: `/v1/orgs/${b.orgId}/documents/${document.id}/signatures`, headers: b.headers });
    expect(sigs.statusCode).toBe(404);
    const direct = await h.app.inject({ url: `/v1/orgs/${a.orgId}/documents`, headers: b.headers });
    expect(direct.statusCode).toBe(404);

    // Neither a member nor staff of gym B can sign gym A's document.
    expect((await signAsMember(memberB, document.id, { signedName: 'Mia Member', version: 1 })).statusCode).toBe(404);
    const staffSign = await h.app.inject({
      method: 'POST',
      url: `/v1/orgs/${b.orgId}/people/${personB}/documents/${document.id}/sign`,
      headers: b.headers,
      payload: { signedName: 'Mia Member', version: 1 },
    });
    expect(staffSign.statusCode).toBe(404);
    expect((await myDocuments(memberB))).toEqual([]);

    const untouched = (await h.app.inject({ url: `/v1/orgs/${a.orgId}/documents`, headers: a.headers })).json();
    expect(untouched[0]).toMatchObject({ version: 1, body: 'I accept the risks.' });
  });
});

describe('signing', () => {
  it('records who signed, from where, and emits document.signed', async () => {
    const owner = await registerOwner(h);
    const member = await addMemberWithAccount(h, owner.orgId);
    const document = await createDocument(owner);

    const res = await signAsMember(member, document.id, { signedName: 'Mia Member', version: 1 });
    expect(res.statusCode).toBe(201);
    const signature = res.json();
    expect(signature).toEqual({
      id: expect.any(String),
      documentId: document.id,
      documentName: 'Liability waiver',
      version: 1,
      personId: member.personId,
      personName: 'Mia Member',
      signedName: 'Mia Member',
      byGuardian: false,
      guardianId: null,
      signedAt: expect.any(String),
    });

    const [row] = await h.db.withOrg(owner.orgId, (tx) => tx.select().from(signatures).where(eq(signatures.id, signature.id)));
    expect(row).toMatchObject({ signedByUserId: member.userId, userAgent: 'vitest-agent', ip: expect.any(String) });
    expect(await eventsOf(owner.orgId, 'document.signed')).toEqual([
      { signatureId: signature.id, documentId: document.id, version: 1, personId: member.personId },
    ]);
  });

  it('rejects a stale version and treats signing twice as one signature', async () => {
    const owner = await registerOwner(h);
    const member = await addMemberWithAccount(h, owner.orgId);
    const document = await createDocument(owner);
    await h.app.inject({ method: 'PATCH', url: `/v1/orgs/${owner.orgId}/documents/${document.id}`, headers: owner.headers, payload: { body: 'New terms.' } });

    const stale = await signAsMember(member, document.id, { signedName: 'Mia Member', version: 1 });
    expect(stale.statusCode).toBe(409);
    const future = await signAsMember(member, document.id, { signedName: 'Mia Member', version: 3 });
    expect(future.statusCode).toBe(409);
    expect((await myDocuments(member))[0].signed).toBe(false);

    const first = await signAsMember(member, document.id, { signedName: 'Mia Member', version: 2 });
    expect(first.statusCode).toBe(201);
    const again = await signAsMember(member, document.id, { signedName: 'Somebody Else', version: 2 });
    expect(again.statusCode).toBe(200);
    expect(again.json()).toEqual(first.json());
    expect(await eventsOf(owner.orgId, 'document.signed')).toHaveLength(1);
  });

  it('lists only active documents to members and refuses signatures on retired ones', async () => {
    const owner = await registerOwner(h);
    const member = await addMemberWithAccount(h, owner.orgId);
    const kept = await createDocument(owner);
    const retired = await createDocument(owner, { name: 'Old rules', body: 'Outdated.' });
    await h.app.inject({ method: 'PATCH', url: `/v1/orgs/${owner.orgId}/documents/${retired.id}`, headers: owner.headers, payload: { active: false } });

    expect((await myDocuments(member)).map((d: { id: string }) => d.id)).toEqual([kept.id]);
    expect((await signAsMember(member, retired.id, { signedName: 'Mia Member', version: 1 })).statusCode).toBe(409);
  });

  it('lets front desk record an in-person signature, but not a coach', async () => {
    const owner = await registerOwner(h);
    const desk = await addStaff(h, owner, 'Front desk');
    const coach = await addStaff(h, owner, 'Coach');
    const document = await createDocument(owner);
    const created = await h.app.inject({ method: 'POST', url: `/v1/orgs/${owner.orgId}/people`, headers: desk.headers, payload: { firstName: 'Walt', lastName: 'Walkin' } });
    const personId = created.json().id as string;
    const url = `/v1/orgs/${owner.orgId}/people/${personId}/documents/${document.id}/sign`;
    const payload = { signedName: 'Walt Walkin', version: 1 };

    expect((await h.app.inject({ method: 'POST', url, headers: coach.headers, payload })).statusCode).toBe(403);
    const res = await h.app.inject({ method: 'POST', url, headers: desk.headers, payload });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ personId, documentId: document.id, version: 1, signedName: 'Walt Walkin' });

    const [row] = await h.db.withOrg(owner.orgId, (tx) => tx.select().from(signatures).where(eq(signatures.id, res.json().id)));
    expect(row!.signedByUserId).toBe(desk.userId);

    const perPerson = await h.app.inject({ url: `/v1/orgs/${owner.orgId}/people/${personId}/signatures`, headers: coach.headers });
    expect(perPerson.statusCode).toBe(200);
    expect(perPerson.json()).toHaveLength(1);

    const missing = await h.app.inject({
      method: 'POST',
      url: `/v1/orgs/${owner.orgId}/people/${owner.orgId}/documents/${document.id}/sign`,
      headers: desk.headers,
      payload,
    });
    expect(missing.statusCode).toBe(404);
  });

  it('cannot alter or remove a signature or published text as a tenant', async () => {
    const owner = await registerOwner(h);
    const member = await addMemberWithAccount(h, owner.orgId);
    const document = await createDocument(owner);
    const signed = await signAsMember(member, document.id, { signedName: 'Mia Member', version: 1 });
    const id = signed.json().id as string;

    const attempts = [
      () => h.db.withOrg(owner.orgId, (tx) => tx.update(signatures).set({ signedName: 'Forged' }).where(eq(signatures.id, id))),
      () => h.db.withOrg(owner.orgId, (tx) => tx.delete(signatures).where(eq(signatures.id, id))),
      () => h.db.withOrg(owner.orgId, (tx) => tx.update(documentVersions).set({ body: 'Rewritten' }).where(eq(documentVersions.documentId, document.id))),
      () => h.db.withOrg(owner.orgId, (tx) => tx.delete(documentVersions).where(eq(documentVersions.documentId, document.id))),
    ];
    for (const attempt of attempts) {
      const err = await attempt().then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(pgCode(err)).toBe(INSUFFICIENT_PRIVILEGE);
    }

    const [row] = await h.db.withOrg(owner.orgId, (tx) => tx.select().from(signatures).where(eq(signatures.id, id)));
    expect(row!.signedName).toBe('Mia Member');
  });
});
