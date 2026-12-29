import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { checkinWorld } from '../../test/checkin.js';
import { addStaff, ORIGIN, harnessForFile } from '../../test/harness.js';

const h = harnessForFile();
const w = checkinWorld(h);

type Gym = Awaited<ReturnType<typeof w.gym>>;
const kioskUrl = (g: Gym, id = '') => `/orgs/${g.orgId}/kiosks${id && `/${id}`}`;
const createKiosk = (g: Gym) => w.ok(w.call(g, 'POST', kioskUrl(g), { name: 'Front door', locationId: g.locationId }));
const setPerson = (personId: string, firstName: string, lastName: string, phone: string | null) =>
  h.db.pool.query('update people set first_name = $2, last_name = $3, phone = $4 where id = $1', [personId, firstName, lastName, phone]);

describe('pairing', () => {
  it('takes a code that works once and for a short time', async () => {
    const g = await w.gym();
    const made = await createKiosk(g);
    expect(made).toMatchObject({ name: 'Front door', status: 'waiting', lastSeenAt: null, pairingCode: expect.stringMatching(/^[0-9A-Z]{4}-[0-9A-Z]{4}$/) });
    expect((await w.pair('0000-0000')).json().error.code).toBe('pairing_code_wrong');

    const device = await w.pairWith(made.pairingCode.toLowerCase().replace('-', ' '));
    expect((await w.pair(made.pairingCode)).statusCode).toBe(404);
    expect(await w.ok(device.call('GET', ''))).toEqual({ gymName: 'Iron Works', brandColor: null, locationName: 'Main floor', timezone: 'UTC', lookup: true, gymCode: null });
    const [listed] = await w.ok(w.call(g, 'GET', kioskUrl(g)));
    expect(listed).toMatchObject({ id: made.id, status: 'paired' });
    expect(Math.abs(Date.parse(listed.lastSeenAt) - Date.now())).toBeLessThan(60_000);
    expect(JSON.stringify(listed)).not.toMatch(/token|hash/i);

    const late = await createKiosk(g);
    await h.db.pool.query("update kiosks set pairing_expires_at = now() - interval '1 second' where id = $1", [late.id]);
    expect((await w.pair(late.pairingCode)).statusCode).toBe(404);
  });

  it('signs out the staff member who paired it on that browser', async () => {
    const g = await w.gym();
    const { pairingCode } = await createKiosk(g);
    const res = await w.pair(pairingCode, { cookie: `oj_session=${g.token}`, origin: ORIGIN });
    expect(res.statusCode).toBe(200);
    expect(res.cookies.find((c) => c.name === 'oj_session')?.value).toBe('');
    expect((await w.call(g, 'GET', '/me')).statusCode).toBe(401);
    expect(res.cookies.find((c) => c.name === 'oj_kiosk')).toMatchObject({ httpOnly: true, sameSite: 'Strict', path: '/v1/kiosk' });
  });

  it('is for those who may manage check-in, at their own gym', async () => {
    const g = await w.gym();
    const rival = await w.gym();
    const kiosk = await w.kiosk(g);
    const desk = await addStaff(h, g, 'Front desk');
    expect((await w.call(desk, 'GET', kioskUrl(g))).statusCode).toBe(403);
    expect((await w.call(desk, 'POST', kioskUrl(g), { name: 'Mine', locationId: g.locationId })).statusCode).toBe(403);
    expect((await w.call(rival, 'POST', kioskUrl(rival), { name: 'Theirs', locationId: g.locationId })).statusCode).toBe(400);
    for (const [method, path, body] of [['PATCH', '', { name: 'x' }], ['DELETE', '', undefined], ['POST', '/pairing-code', undefined]] as const) {
      expect((await w.call(rival, method, `${kioskUrl(rival, kiosk.id)}${path}`, body)).statusCode).toBe(404);
    }
    expect((await kiosk.call('GET', '')).statusCode).toBe(200);
  });

  it('can be renamed, moved to another tablet and revoked', async () => {
    const g = await w.gym();
    const first = await w.kiosk(g);
    expect((await w.ok(w.call(g, 'PATCH', kioskUrl(g, first.id), { name: 'Back door' }))).name).toBe('Back door');

    const { pairingCode } = await w.ok(w.call(g, 'POST', `${kioskUrl(g, first.id)}/pairing-code`));
    expect((await first.call('GET', '')).statusCode).toBe(200);
    const second = await w.pairWith(pairingCode);
    expect(await w.refusal(first.call('GET', ''))).toEqual([401, 'kiosk_not_paired']);
    expect((await second.call('GET', '')).statusCode).toBe(200);

    const revoke = () => w.ok(w.call(g, 'DELETE', kioskUrl(g, first.id)));
    expect((await revoke()).status).toBe('revoked');
    expect((await revoke()).status).toBe('revoked');
    expect(await w.refusal(second.call('GET', ''))).toEqual([401, 'kiosk_not_paired']);
    expect(await w.refusal(second.scan('12345678'))).toEqual([401, 'kiosk_not_paired']);
    expect((await w.call(g, 'POST', `${kioskUrl(g, first.id)}/pairing-code`)).statusCode).toBe(404);
    for (const type of ['kiosk.created', 'kiosk.updated', 'kiosk.revoked']) expect(await w.events(g, type)).toHaveLength(1);
    expect(await w.events(g, 'kiosk.paired')).toHaveLength(2);
  });
});

describe('access', () => {
  it('opens the kiosk routes and nothing else', async () => {
    const g = await w.gym();
    const kiosk = await w.kiosk(g);
    const m = await w.member(g);
    const token = kiosk.cookie.split('=')[1]!;
    for (const headers of [{ authorization: `Bearer ${token}` }, { cookie: `oj_session=${token}` }, { cookie: kiosk.cookie }]) {
      for (const url of ['/me', `/orgs/${g.orgId}/people`, `/orgs/${g.orgId}/people/${m.personId}`, `/orgs/${g.orgId}/invoices`, `/orgs/${g.orgId}/locations`]) {
        expect((await h.app.inject({ url: `/v1${url}`, headers })).statusCode).toBe(401);
      }
    }
    // Nor does a staff member's sign-in open the kiosk's.
    expect((await h.app.inject({ url: '/v1/kiosk', headers: g.headers })).statusCode).toBe(401);
    // Another site cannot use the tablet's cookie.
    const foreign = await h.app.inject({
      method: 'POST',
      url: '/v1/kiosk/scan',
      headers: { cookie: kiosk.cookie, origin: 'https://evil.example' },
      payload: { value: await m.code(), requestId: randomUUID() },
    });
    expect(foreign.statusCode).toBe(403);
  });
});

describe('scanning', () => {
  it('shows who it is by first name and what they can check in to, and checks them in', async () => {
    const g = await w.gym();
    const kiosk = await w.kiosk(g);
    const annex = await w.addLocation(g, 'Annex');
    const booked = await w.addClass(g, 10, { name: 'WOD' });
    const free = await w.addClass(g, 20, { name: 'Yoga' });
    const running = await w.addClass(g, -10, { name: 'Running' });
    const full = await w.addClass(g, 15, { name: 'Full', capacity: 1 });
    await w.addClass(g, 45, { name: 'Later' });
    const away = await w.addClass(g, 10, { name: 'Elsewhere', locationId: annex });
    await (await w.member(g)).book(full);
    const m = await w.member(g, { credits: 5 });
    await m.book(booked);

    const requestId = randomUUID();
    const code = await m.code();
    const visit = await w.ok(kiosk.scan(code, requestId));
    expect(Object.keys(visit).sort()).toEqual(['firstName', 'openGym', 'options', 'visitId']);
    expect(visit).toMatchObject({ firstName: 'Mia', openGym: true });
    expect(visit.options.map((o: { name: string; booked: boolean; checkedIn: boolean }) => [o.name, o.booked, o.checkedIn])).toEqual([
      ['WOD', true, false],
      ['Yoga', false, false],
    ]);
    expect(JSON.stringify(visit)).not.toMatch(new RegExp(`${m.personId}|Member|example.com`));
    // The answer got lost and the kiosk asks again: the same visit. The same code in a new request is a replay.
    expect((await w.ok(kiosk.scan(code, requestId))).visitId).toBe(visit.visitId);
    // Somebody else is never taken for them.
    expect(await w.refusal(kiosk.scan(await (await w.member(g)).code(), requestId))).toEqual([409, 'already_sent']);
    expect(await w.refusal(kiosk.scan(code))).toEqual([403, 'code_used']);

    const done = await w.ok(kiosk.checkIn(visit.visitId, booked));
    expect(done).toEqual({ firstName: 'Mia', className: 'WOD', startsAt: expect.any(String), alreadyCheckedIn: false, seeFrontDesk: false });
    expect(await w.ok(kiosk.checkIn(visit.visitId, booked))).toMatchObject({ alreadyCheckedIn: true });
    expect(await w.credits(m.subscriptionId)).toBe(4);

    // Walking in to a class with a free spot books it, for a credit.
    await w.ok(kiosk.checkIn(visit.visitId, free));
    expect(await w.credits(m.subscriptionId)).toBe(3);
    expect(await w.refusal(kiosk.checkIn(visit.visitId, full))).toEqual([409, 'class_full']);
    expect(await w.refusal(kiosk.checkIn(visit.visitId, running))).toEqual([409, 'session_started']);
    expect(await w.refusal(kiosk.checkIn(visit.visitId, away))).toEqual([404, 'not_found']);
    expect(await w.ok(kiosk.checkIn(visit.visitId, null))).toMatchObject({ className: null, alreadyCheckedIn: false });
    expect(await w.credits(m.subscriptionId)).toBe(2);
    expect((await w.checkinRows(g)).map((r) => [r.method, r.location_id])).toEqual(Array(3).fill(['kiosk', g.locationId]));
  });

  it('does not take a place on the waitlist for a booking', async () => {
    const g = await w.gym();
    const kiosk = await w.kiosk(g);
    const session = await w.addClass(g, 10, { capacity: 1 });
    await (await w.member(g)).book(session);
    const waiting = await w.member(g);
    await waiting.book(session);
    const visit = await w.ok(kiosk.scan(await waiting.code()));
    expect(visit.options).toEqual([]);
    expect(await w.refusal(kiosk.checkIn(visit.visitId, session))).toEqual([409, 'not_booked']);
  });

  it('gives the last free spot to one of two people at two kiosks', async () => {
    const g = await w.gym();
    const kiosks = [await w.kiosk(g), await w.kiosk(g)];
    const session = await w.addClass(g, 10, { capacity: 1 });
    const visits = await Promise.all(kiosks.map(async (k) => (await w.ok(k.scan(await (await w.member(g)).code()))).visitId));
    const answers = await Promise.all(kiosks.map((k, i) => k.checkIn(visits[i], session)));
    expect(answers.map((a) => a.statusCode).sort()).toEqual([200, 409]);
  });

  it('keeps what a refusal is about off the public screen', async () => {
    const g = await w.gym();
    const kiosk = await w.kiosk(g);
    const session = await w.addClass(g, 10);
    const answer = async (m: Awaited<ReturnType<typeof w.member>>) => {
      const visit = await w.ok(kiosk.scan(await m.code()));
      return (await kiosk.checkIn(visit.visitId, session)).json().error;
    };
    const desk = { code: 'see_front_desk', message: 'Please see the front desk' };
    const late = await w.member(g, { status: 'past_due' });
    expect(await answer(late)).toEqual(desk);
    expect(await answer(await w.member(g, { credits: 0 }))).toEqual(desk);
    expect(await answer(await w.member(g, { membership: false }))).toEqual(desk);

    await w.addWaiver(g);
    const unsigned = await answer(await w.member(g, { status: 'past_due' }));
    expect(unsigned.code).toBe('waiver_required');
    expect(unsigned.message).not.toMatch(/past due|payment|Liability/);
    expect(await w.checkinRows(g)).toHaveLength(0);

    // A gym that only warns lets them in and has them stop at the desk.
    await w.ok(w.call(g, 'PATCH', `/orgs/${g.orgId}/checkin-settings`, { waiverPolicy: 'warn', pastDuePolicy: 'warn' }));
    const visit = await w.ok(kiosk.scan(await late.code(1)));
    expect(await w.ok(kiosk.checkIn(visit.visitId, session))).toMatchObject({ seeFrontDesk: true });
    expect((await w.checkinRows(g))[0].problems).toEqual(['waiver_required', 'past_due']);
  });

  it('identifies someone for this kiosk only, and for two minutes', async () => {
    const g = await w.gym();
    const [one, two] = [await w.kiosk(g), await w.kiosk(g)];
    const m = await w.member(g);
    const { visitId } = await w.ok(one.scan(await m.code()));
    expect(await w.refusal(two.checkIn(visitId, null))).toEqual([409, 'visit_expired']);
    await h.db.pool.query("update kiosk_visits set expires_at = now() - interval '1 second' where id = $1", [visitId]);
    expect(await w.refusal(one.checkIn(visitId, null))).toEqual([409, 'visit_expired']);
    await w.ok(one.scan(await m.code(1)));
    expect((await h.db.pool.query('select count(*)::int as n from kiosk_visits where org_id = $1', [g.orgId])).rows[0].n).toBe(1);
  });

  it('offers open gym only where the gym wants it', async () => {
    const g = await w.gym({ kioskOpenGym: false });
    const kiosk = await w.kiosk(g);
    const visit = await w.ok(kiosk.scan(await (await w.member(g)).code()));
    expect(visit.openGym).toBe(false);
    expect(await w.refusal(kiosk.checkIn(visit.visitId, null))).toEqual([403, 'open_gym_off']);
  });
});

describe('looking someone up', () => {
  it('takes a whole name and the end of the phone number, and never hints at who is there', async () => {
    const g = await w.gym();
    const kiosk = await w.kiosk(g);
    const [jose, ana, leo, short] = [await w.member(g), await w.member(g), await w.member(g), await w.member(g)];
    await setPerson(jose.personId, 'José', 'García', '+1 (555) 010-4321');
    await setPerson(ana.personId, 'Ana', 'Brook-Lane', '555 010 7777');
    await setPerson(leo.personId, 'Leo', 'Brook-Lane', '555 010 7777');
    await setPerson(short.personId, 'Sho', 'Rt', '1234');

    for (const name of ['jose garcia', 'GARCÍA', 'José', 'garcia, jose']) expect((await w.ok(kiosk.lookup(name, '4321'))).firstName).toBe('José');
    const nobody = await kiosk.lookup('Nobody', '4321');
    const wrongDigits = await kiosk.lookup('García', '0000');
    expect([nobody.statusCode, nobody.json()]).toEqual([404, wrongDigits.json()]);
    expect(nobody.json().error.code).toBe('person_not_found');
    expect((await kiosk.lookup('Gar', '4321')).statusCode).toBe(404);
    // Too short to be a phone number.
    expect((await kiosk.lookup('Sho Rt', '1234')).statusCode).toBe(404);
    expect(await w.refusal(kiosk.lookup('Brook-Lane', '7777'))).toEqual([409, 'name_ambiguous']);
    expect((await w.ok(kiosk.lookup('Leo Brook Lane', '7777'))).firstName).toBe('Leo');
    // That was the tenth try within a minute. Scanning goes on.
    expect(await w.refusal(kiosk.lookup('Leo Brook Lane', '7777'))).toEqual([429, 'rate_limited']);
    expect((await kiosk.scan('12345678')).statusCode).toBe(403);
  });

  it('sends two people of the same name and number to the front desk, and stays within the gym', async () => {
    const g = await w.gym();
    const rival = await w.gym();
    const [a, b] = [await w.member(g), await w.member(g)];
    for (const m of [a, b]) await setPerson(m.personId, 'Sam', 'Twin', '5550102222');
    const kiosk = await w.kiosk(g);
    expect(await w.refusal(kiosk.lookup('Sam Twin', '2222'))).toEqual([409, 'name_ambiguous']);
    expect((await (await w.kiosk(rival)).lookup('Sam Twin', '2222')).statusCode).toBe(404);

    await w.ok(w.call(g, 'PATCH', `/orgs/${g.orgId}/checkin-settings`, { kioskLookup: false }));
    expect(await w.refusal(kiosk.lookup('Sam Twin', '2222'))).toEqual([403, 'lookup_off']);
    expect((await w.ok(kiosk.call('GET', ''))).lookup).toBe(false);
  });
});
