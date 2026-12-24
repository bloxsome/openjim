import { memberCode } from '@openjim/checkin-code';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkinWorld } from '../../test/checkin.js';
import { addStaff, startHarness, type Harness } from '../../test/harness.js';
import { currentKioskCode, currentPosterCode } from './gym-code.js';

let h: Harness;
let w: ReturnType<typeof checkinWorld>;
beforeAll(async () => {
  h = await startHarness();
  w = checkinWorld(h);
});
afterAll(async () => {
  await h.close();
});

type Gym = Awaited<ReturnType<typeof w.gym>>;
const staffCheckIn = (g: Gym, body: object) => w.call(g, 'POST', `/orgs/${g.orgId}/checkins`, body);
const scan = (g: Gym, value: string) => w.call(g, 'POST', `/orgs/${g.orgId}/checkins/scan`, { value });

describe('rules', () => {
  it('gives each reason to refuse a code of its own, the same for staff and for the member', async () => {
    const g = await w.gym();
    const session = await w.addClass(g, 10);
    const lapsed = await w.member(g);
    const canceled = await w.member(g);
    const prepaid = await w.member(g, { credits: 1 });
    for (const m of [lapsed, canceled, prepaid]) await m.book(session);
    await w.setSubscription(lapsed.subscriptionId, 'past_due');
    await w.setSubscription(canceled.subscriptionId, 'canceled');
    await w.setSubscription(prepaid.subscriptionId, 'expired');

    expect(await w.refusal(staffCheckIn(g, { personId: lapsed.personId, sessionId: session }))).toEqual([403, 'past_due']);
    expect(await w.refusal(lapsed.checkIn(session))).toEqual([403, 'past_due']);
    expect(await w.refusal(canceled.checkIn(session))).toEqual([403, 'no_membership']);
    // The credit held at booking has paid for this class.
    expect((await prepaid.checkIn(session)).statusCode).toBe(201);

    // Falling behind on one membership does not matter to someone whom another one covers.
    const switched = await w.member(g);
    const later = await w.addClass(g, 20);
    await switched.book(later);
    await w.setSubscription(switched.subscriptionId, 'past_due');
    await h.db.pool.query(
      `insert into subscriptions (org_id, person_id, plan_id, status, price_amount, currency)
       select org_id, person_id, plan_id, 'active', price_amount, currency from subscriptions where id = $1`,
      [switched.subscriptionId],
    );
    expect((await switched.checkIn(later)).statusCode).toBe(201);

    const visit = (personId: string) => w.refusal(staffCheckIn(g, { personId, locationId: g.locationId }));
    expect(await visit((await w.member(g, { credits: 0 })).personId)).toEqual([403, 'no_credits']);
    expect(await visit((await w.member(g, { membership: false })).personId)).toEqual([403, 'no_membership']);
    expect(await visit(lapsed.personId)).toEqual([403, 'past_due']);

    // A waiver published after booking counts too, and staff are told everything at once.
    await w.addWaiver(g);
    const both = await staffCheckIn(g, { personId: lapsed.personId, sessionId: session });
    expect(both.json().error.code).toBe('waiver_required');
    expect(both.json().error.message).toMatch(/^These documents must be signed first: Liability waiver\. The payment for .+ is overdue\./);
  });

  it('lets a gym warn about a reason or ignore it instead', async () => {
    const g = await w.gym({ waiverPolicy: 'warn', pastDuePolicy: 'warn', membershipPolicy: 'allow' });
    await w.addWaiver(g);
    const late = await w.member(g, { status: 'past_due' });
    const res = await staffCheckIn(g, { personId: late.personId, locationId: g.locationId });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ problems: ['waiver_required', 'past_due'], overrideReason: null, overriddenByUserId: null });

    const guest = await w.member(g, { membership: false });
    expect((await staffCheckIn(g, { personId: guest.personId, locationId: g.locationId })).json().problems).toEqual(['waiver_required']);
  });

  it('lets staff set a refusal aside with a reason, which is kept', async () => {
    const g = await w.gym();
    const coach = { ...g, ...(await addStaff(h, g, 'Coach')) };
    const waiver = await w.addWaiver(g);
    const pack = await w.member(g, { credits: 2 });
    const visit = { personId: pack.personId, locationId: g.locationId };

    expect(await w.refusal(staffCheckIn(coach, { ...visit, override: true }))).toEqual([400, 'bad_request']);
    const made = await w.ok(staffCheckIn(coach, { ...visit, override: true, reason: 'Signs on paper today' }));
    expect(made).toMatchObject({ problems: ['waiver_required'], overrideReason: 'Signs on paper today', overriddenByUserId: coach.userId });
    // The waiver was set aside, not the price of the visit.
    expect(await w.credits(pack.subscriptionId)).toBe(1);

    // With nothing in the way there is nothing to set aside.
    await h.db.pool.query('update documents set active = false where id = $1', [waiver.id]);
    const other = await w.member(g);
    const plain = await w.ok(staffCheckIn(coach, { personId: other.personId, locationId: g.locationId, override: true, reason: 'To be safe' }));
    expect(plain).toMatchObject({ problems: [], overrideReason: null, overriddenByUserId: null });

    const session = await w.addClass(g, -5);
    const walkIn = await w.member(g, { membership: false });
    const given = await w.ok(staffCheckIn(coach, { personId: walkIn.personId, sessionId: session, override: true, reason: 'Trial class' }));
    expect(given.problems).toEqual(['not_booked', 'no_membership']);
  });

  it('records one open-gym visit, and takes one credit, however many taps arrive at once', async () => {
    const g = await w.gym({ repeatMinutes: 5 });
    const pack = await w.member(g, { credits: 3 });
    const visit = () => staffCheckIn(g, { personId: pack.personId, locationId: g.locationId });
    const taps = await Promise.all([visit(), visit(), visit(), visit()]);
    expect(taps.map((t) => t.statusCode).sort()).toEqual([200, 200, 200, 201]);
    expect(new Set(taps.map((t) => t.json().id)).size).toBe(1);
    expect(await w.credits(pack.subscriptionId)).toBe(2);
    expect(await w.checkinRows(g)).toHaveLength(1);
    expect(await w.events(g, 'checkin.created')).toHaveLength(1);

    // Another location is another visit; so is the same one once the gym's time has passed.
    const second = await w.addLocation(g, 'Annex');
    expect((await staffCheckIn(g, { personId: pack.personId, locationId: second })).statusCode).toBe(201);
    await h.db.pool.query("update checkins set checked_in_at = checked_in_at - interval '6 minutes' where org_id = $1", [g.orgId]);
    expect((await visit()).statusCode).toBe(201);
  });

  it('are changed only by those who may, one gym at a time', async () => {
    const g = await w.gym();
    const url = `/orgs/${g.orgId}/checkin-settings`;
    const before = await w.ok(w.call(g, 'GET', url));
    expect(before).toMatchObject({ opensMinutesBefore: 30, waiverPolicy: 'block', appCheckin: 'anywhere', repeatMinutes: 60 });
    const admin = await addStaff(h, g, 'Admin');
    expect(await w.ok(w.call(admin, 'PATCH', url, { opensMinutesBefore: 90 }))).toEqual({ ...before, opensMinutesBefore: 90 });
    expect(await w.events(g, 'checkin_settings.updated')).toEqual([{ orgId: g.orgId }]);

    const desk = await addStaff(h, g, 'Front desk');
    expect((await w.call(desk, 'GET', url)).statusCode).toBe(200);
    expect((await w.call(desk, 'PATCH', url, { waiverPolicy: 'allow' })).statusCode).toBe(403);
    expect((await w.call(g, 'PATCH', url, { opensMinutesBefore: 0 })).statusCode).toBe(400);
    const rival = await w.gym();
    expect((await w.call(rival, 'PATCH', url, { waiverPolicy: 'allow' })).statusCode).toBe(404);
    expect(await w.ok(w.call(rival, 'GET', `/orgs/${rival.orgId}/checkin-settings`))).toEqual(before);

    const m = await w.member(g);
    expect(await w.ok(w.call(m, 'GET', `/my/orgs/${g.orgId}/checkin-settings`))).toEqual({ opensMinutesBefore: 90, appCheckin: 'anywhere', waiverPolicy: 'block' });
    const session = await w.addClass(g, 80);
    await m.book(session);
    expect((await m.checkIn(session)).statusCode).toBe(201);
  });
});

describe('rotating codes', () => {
  it('identify the member once, within a short window', async () => {
    const g = await w.gym();
    const desk = { ...g, ...(await addStaff(h, g, 'Front desk')) };
    const m = await w.member(g);

    const credential = await m.credential();
    expect(credential.secret).toMatch(/^[0-9a-f]{64}$/);
    expect(Math.abs(Date.parse(credential.serverTime) - Date.now())).toBeLessThan(5000);
    expect(await m.credential()).toMatchObject({ id: credential.id, secret: credential.secret });

    expect(await w.refusal(scan(desk, await m.code(-3)))).toEqual([403, 'code_expired']);
    expect(await w.refusal(scan(desk, await m.code(3)))).toEqual([403, 'code_expired']);
    const older = await m.code(-1);
    const code = await m.code();
    expect(await w.ok(scan(desk, code.toLowerCase()))).toEqual({ id: m.personId, firstName: 'Mia', lastName: 'Member' });
    expect(await w.refusal(scan(desk, code))).toEqual([403, 'code_used']);
    // A photo of the code before it does not work either once a later one was used.
    expect(await w.refusal(scan(desk, older))).toEqual([403, 'code_used']);
    expect((await scan(desk, await m.code(1))).statusCode).toBe(200);
  });

  it('let only one of several readers have a code', async () => {
    const g = await w.gym();
    const m = await w.member(g);
    const code = await m.code();
    const answers = await Promise.all(Array.from({ length: 5 }, () => scan(g, code)));
    expect(answers.map((a) => a.statusCode).sort()).toEqual([200, 403, 403, 403, 403]);
  });

  it('cannot be made up, and mean nothing at another gym', async () => {
    const g = await w.gym();
    const m = await w.member(g);
    const credential = await m.credential();
    const other = await (await w.member(g)).credential();
    // The secret of one member with the id of another.
    expect(await w.refusal(scan(g, memberCode({ id: credential.id, secret: other.secret }, Date.now())))).toEqual([403, 'code_unknown']);
    const rival = await w.gym();
    expect(await w.refusal(scan(rival, await m.code()))).toEqual([403, 'code_unknown']);
    expect((await scan(g, await m.code())).statusCode).toBe(200);
  });

  it('stop at once when staff revoke the device, until the member signs in again', async () => {
    const g = await w.gym();
    const m = await w.member(g);
    const code = await m.code();
    const credentials = `/orgs/${g.orgId}/people/${m.personId}/checkin-credentials`;
    const [listed] = await w.ok(w.call(g, 'GET', credentials));
    expect(listed).toMatchObject({ kind: 'qr', status: 'active', lastUsedAt: null });
    expect(JSON.stringify(listed)).not.toContain((await m.credential()).secret);

    const revoke = () => w.ok(w.call(g, 'DELETE', `/orgs/${g.orgId}/checkin-credentials/${listed.id}`));
    expect((await revoke()).status).toBe('revoked');
    expect((await revoke()).status).toBe('revoked');
    expect(await w.events(g, 'checkin_credential.revoked')).toEqual([{ credentialId: listed.id, personId: m.personId, kind: 'qr' }]);
    expect(await w.refusal(scan(g, code))).toEqual([403, 'code_revoked']);
    // Whoever has the phone cannot simply ask for new codes.
    expect(await w.refusal(w.call(m, 'POST', `/my/orgs/${g.orgId}/checkin-code`))).toEqual([403, 'code_revoked']);

    const login = await w.ok(w.call({ headers: { authorization: '' } }, 'POST', '/auth/login', { email: m.email, password: 'member long password' }));
    const again = await w.ok(w.call({ headers: { authorization: `Bearer ${login.token}` } }, 'POST', `/my/orgs/${g.orgId}/checkin-code`));
    expect((await scan(g, memberCode(again, Date.now()))).statusCode).toBe(200);
  });

  it('end with the sign-in on that device', async () => {
    const g = await w.gym();
    const [out, over] = [await w.member(g), await w.member(g)];
    const code = await out.code();
    await w.call(out, 'POST', '/auth/logout');
    expect(await w.refusal(scan(g, code))).toEqual([403, 'code_unknown']);

    const late = await over.code();
    await h.db.pool.query("update checkin_credentials set expires_at = now() - interval '1 second' where person_id = $1", [over.personId]);
    expect(await w.refusal(scan(g, late))).toEqual([403, 'code_revoked']);
    expect(await w.ok(w.call(g, 'GET', `/orgs/${g.orgId}/people/${over.personId}/checkin-credentials`))).toEqual([]);
  });
});

describe('cards and tags', () => {
  it('are found however the reader writes them, and only while they are valid', async () => {
    const g = await w.gym();
    const desk = { ...g, ...(await addStaff(h, g, 'Front desk')) };
    const [a, b] = [await w.member(g), await w.member(g)];
    const give = (personId: string, body: object) => w.call(desk, 'POST', `/orgs/${g.orgId}/people/${personId}/checkin-credentials`, body);

    const tag = await w.ok(give(a.personId, { kind: 'nfc', value: '04:a2:2b:9c', label: 'Blue wristband' }));
    expect(tag).toMatchObject({ kind: 'nfc', label: 'Blue wristband', status: 'active', value: null });
    expect((await w.ok(scan(desk, '04A22B9C\n'))).id).toBe(a.personId);
    expect((await w.ok(scan(desk, '04A22B9C'))).id).toBe(a.personId);
    const stored = await h.db.pool.query('select value_hash, last_used_at from checkin_credentials where id = $1', [tag.id]);
    expect(stored.rows[0].value_hash).not.toContain('04A2');
    expect(stored.rows[0].last_used_at).not.toBeNull();

    expect(await w.refusal(give(b.personId, { kind: 'card_code', value: '04a22b9c' }))).toEqual([409, 'credential_taken']);
    await w.ok(w.call(desk, 'DELETE', `/orgs/${g.orgId}/checkin-credentials/${tag.id}`));
    expect(await w.refusal(scan(desk, '04a22b9c'))).toEqual([403, 'code_revoked']);
    await w.ok(give(b.personId, { kind: 'card_code', value: '04a22b9c' }));
    expect((await w.ok(scan(desk, '04a22b9c'))).id).toBe(b.personId);

    const card = await w.ok(give(a.personId, { kind: 'card_code' }));
    expect(card.value).toMatch(/^\d{10}$/);
    expect((await w.ok(scan(desk, card.value))).id).toBe(a.personId);
    expect(await w.events(g, 'checkin_credential.added')).toHaveLength(3);
  });

  it('must have a usable number and an owner at this gym', async () => {
    const g = await w.gym();
    const m = await w.member(g);
    const give = (who: Gym, personId: string, body: object) => w.call(who, 'POST', `/orgs/${who.orgId}/people/${personId}/checkin-credentials`, body);
    for (const body of [{ kind: 'nfc' }, { kind: 'card_code', value: '12 34' }, { kind: 'card_code', value: await m.code() }, { kind: 'qr', value: '12345678' }]) {
      expect((await give(g, m.personId, body)).statusCode).toBe(400);
    }
    expect(await w.refusal(scan(g, '1234'))).toEqual([403, 'code_unknown']);

    const rival = await w.gym();
    expect((await give(rival, m.personId, { kind: 'card_code' })).statusCode).toBe(404);
    const card = await w.ok(give(g, m.personId, { kind: 'card_code', value: 'KEYTAG-1' }));
    expect(await w.refusal(scan(rival, 'KEYTAG-1'))).toEqual([403, 'code_unknown']);
    expect((await w.call(rival, 'DELETE', `/orgs/${rival.orgId}/checkin-credentials/${card.id}`)).statusCode).toBe(404);
    expect((await w.call(m, 'GET', `/orgs/${g.orgId}/people/${m.personId}/checkin-credentials`)).statusCode).toBe(404);
  });
});

describe('checking in from the app', () => {
  it('can be switched off', async () => {
    const g = await w.gym({ appCheckin: 'off' });
    const m = await w.member(g);
    const session = await w.addClass(g, 10);
    await m.book(session);
    expect(await w.refusal(m.checkIn(session))).toEqual([403, 'app_checkin_off']);
  });

  it('can ask for the code of the place the class is at', async () => {
    const g = await w.gym({ appCheckin: 'gym_code' });
    const annex = await w.addLocation(g, 'Annex');
    const rival = await w.gym({ appCheckin: 'gym_code' });
    const poster = async (of: Gym, locationId: string) => w.ok(w.call(of, 'GET', `/orgs/${of.orgId}/locations/${locationId}/gym-code`));
    const m = await w.member(g);
    const session = await w.addClass(g, 10);
    await m.book(session);

    expect(await w.refusal(m.checkIn(session))).toEqual([403, 'gym_code_required']);
    for (const elsewhere of [await poster(g, annex), await poster(rival, rival.locationId)]) {
      expect(await w.refusal(m.checkIn(session, elsewhere.code))).toEqual([403, 'gym_code_wrong']);
    }
    const old = await poster(g, g.locationId);
    expect(old).toEqual({ code: expect.stringMatching(/^[0-9A-Z]{10}$/), url: `http://localhost:3000/check-in#${old.code}` });
    expect(await poster(g, g.locationId)).toEqual(old);
    const replaced = await w.ok(w.call(g, 'POST', `/orgs/${g.orgId}/locations/${g.locationId}/gym-code/replace`));
    expect(await w.refusal(m.checkIn(session, old.code))).toEqual([403, 'gym_code_wrong']);
    // Typed by hand: small letters and a space.
    expect((await m.checkIn(session, `${replaced.code.slice(0, 5)} ${replaced.code.slice(5)}`.toLowerCase())).statusCode).toBe(201);

    const desk = await addStaff(h, g, 'Front desk');
    expect((await w.call(desk, 'GET', `/orgs/${g.orgId}/locations/${g.locationId}/gym-code`)).statusCode).toBe(403);
    expect((await w.call(rival, 'GET', `/orgs/${rival.orgId}/locations/${g.locationId}/gym-code`)).statusCode).toBe(404);
  });

  it('can insist on the changing code of a kiosk', async () => {
    const g = await w.gym({ appCheckin: 'kiosk_code' });
    const m = await w.member(g);
    const session = await w.addClass(g, 10);
    await m.book(session);
    const at = (minutesAgo: number) => h.db.withOrg(g.orgId, (tx) => currentKioskCode(tx, g.orgId, g.locationId, new Date(Date.now() - minutesAgo * 60_000)));
    const poster = await h.db.withOrg(g.orgId, (tx) => currentPosterCode(tx, g.orgId, g.locationId));
    expect(await w.refusal(m.checkIn(session, poster))).toEqual([403, 'gym_code_wrong']);
    expect(await w.refusal(m.checkIn(session, await at(4)))).toEqual([403, 'gym_code_wrong']);

    const shown = await w.ok((await w.kiosk(g)).call('GET', ''));
    expect(shown.gymCode.code).toMatch(/^\d{6}$/);
    expect(await at(0)).toMatch(/^\d{6}$/);
    expect((await m.checkIn(session, shown.gymCode.code)).statusCode).toBe(201);
  });

  it('allows a member few enough tries that a code cannot be guessed', async () => {
    const g = await w.gym({ appCheckin: 'kiosk_code' });
    const m = await w.member(g);
    const session = await w.addClass(g, 10);
    await m.book(session);
    const tries = [];
    for (let i = 0; i < 21; i++) tries.push((await m.checkIn(session, 'wrong')).statusCode);
    expect(tries.filter((s) => s === 403)).toHaveLength(20);
    expect(tries[20]).toBe(429);
    // Signing in again gives no new tries.
    const again = await h.app.inject({ method: 'POST', url: '/v1/auth/login', payload: { email: m.email, password: 'member long password' } });
    const headers = { authorization: `Bearer ${again.json().token}` };
    expect((await w.call({ headers }, 'POST', `/my/orgs/${g.orgId}/checkins`, { sessionId: session, gymCode: 'wrong' })).statusCode).toBe(429);
    // Someone else at the same address is not held up.
    const other = await w.member(g);
    expect((await other.checkIn(session, 'wrong')).statusCode).toBe(403);
  });
});
