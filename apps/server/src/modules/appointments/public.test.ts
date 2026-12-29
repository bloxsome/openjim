import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { harnessForFile, unique } from '../../test/harness.js';
import { appointmentWorld } from '../../test/appointments.js';

const h = harnessForFile();
const w = appointmentWorld(h);

async function openGym(type: object = {}) {
  const g = await w.gym({ name: 'Free intro', priceAmount: 0, public: true, ...type });
  const path = `/orgs/${g.owner.slug}`;
  const ask = (startsAt: string, email: string, extra: object = {}) =>
    w.open('POST', `${path}/appointments`, { ...g.place(startsAt), firstName: 'Nora', lastName: 'New', email, phone: '555 0101', ...extra });
  return { ...g, path, ask };
}
const email = () => `prospect-${unique()}@example.com`;
const people = async (orgId: string, address: string) =>
  (await h.db.pool.query('select id, first_name, status, phone from people where org_id = $1 and lower(email) = lower($2)', [orgId, address])).rows;

describe('booking without an account', () => {
  it('makes a lead with the appointment attached, who can cancel from the link', async () => {
    const g = await openGym();
    await g.addType({ name: 'Members only', priceAmount: 0 });
    const page = await w.created(w.open('GET', `${g.path}/appointment-types`));
    expect(page).toMatchObject({ gymName: 'Iron Works', types: [{ name: 'Free intro', coaches: [{ name: 'Alex Coach' }] }] });
    expect(page.types).toHaveLength(1);
    const slots = await w.created(w.open('GET', `${g.path}/appointment-types/${g.pt.id}/slots?from=${w.at(3, '09:00')}&to=${w.at(3, '10:00')}`));
    const address = email();
    const requestId = randomUUID();
    const booking = await w.created(g.ask(slots[0].startsAt, address, { requestId }));
    expect(booking).toMatchObject({ gymName: 'Iron Works', type: 'Free intro', coach: 'Alex Coach', status: 'booked', canCancel: true, dueAmount: 0 });
    expect((await w.created(g.ask(slots[0].startsAt, address, { requestId }))).token).toBe(booking.token);
    for (const change of [{ firstName: 'Norah' }, { email: email() }, { startsAt: w.at(4, '09:00') }]) {
      expect(await w.refusal(g.ask(slots[0].startsAt, address, { requestId, ...change }))).toEqual([409, 'already_sent']);
    }

    const [lead] = await people(g.owner.orgId, address);
    expect(lead).toMatchObject({ first_name: 'Nora', status: 'lead', phone: '555 0101' });
    expect(await w.ok(g.owner, 'GET', `/people/${lead.id}/appointments`)).toMatchObject([{ type: { name: 'Free intro' }, status: 'booked' }]);
    expect(await w.events(g.owner.orgId, 'person.')).toEqual(['person.created']);

    expect(await w.mail(g.owner.orgId, address)).toEqual([expect.stringContaining('You are booked: Free intro')]);
    const { text } = h.email.sent.find((m) => m.input.to.address === address)!.input;
    expect(text).toContain(`/booking/${booking.token}`);
    expect(await w.created(w.open('POST', `/appointments/${booking.token}/cancel`))).toMatchObject({ status: 'canceled', canCancel: false });
    expect(await w.created(w.open('GET', `/appointments/${booking.token}`))).toMatchObject({ status: 'canceled' });
    expect((await w.open('GET', `/appointments/${'x'.repeat(43)}`)).statusCode).toBe(404);
  });

  it('attaches to someone the gym knows without saying so or changing them', async () => {
    const g = await openGym();
    const member = await g.member();
    const booking = await w.created(g.ask(w.at(3, '09:00'), member.email.toUpperCase(), { firstName: 'Someone', lastName: 'Else' }));
    expect(JSON.stringify(booking)).not.toContain('Mia');
    expect(await people(g.owner.orgId, member.email)).toEqual([{ id: member.personId, first_name: 'Mia', status: 'active', phone: null }]);
    expect(await w.created(w.my(member, 'GET', '/appointments'))).toHaveLength(1);

    // Asked for several times at once, a new address becomes one person.
    const address = email();
    await Promise.all(['10:00', '11:00', '12:00'].map((t) => g.ask(w.at(4, t), address).then((r) => expect(r.statusCode).toBe(201))));
    expect(await people(g.owner.orgId, address)).toHaveLength(1);
  });

  it('does not tell a stranger that someone already has an appointment', async () => {
    const g = await openGym({ capacity: 3 });
    const member = await g.member();
    await w.created(g.book(member, w.at(3, '09:00')));
    // At another time it answers as it does for anyone, and at the same one as if someone had been faster.
    expect((await g.ask(w.at(4, '09:00'), member.email)).statusCode).toBe(201);
    expect(await w.refusal(g.ask(w.at(3, '09:00'), member.email))).toEqual([409, 'slot_taken']);
  });

  it('lets nobody fill the calendar or a mailbox from this page', async () => {
    const g = await openGym();
    const address = email();
    for (const time of ['06:00', '07:00', '08:00']) await w.created(g.ask(w.at(3, time), address));
    expect(await w.refusal(g.ask(w.at(3, '09:00'), address))).toEqual([409, 'not_online']);
    expect((await g.ask(w.at(3, '09:00'), email())).statusCode).toBe(201);

    // As many as the gym takes in an hour, counted across addresses.
    await h.db.pool.query(
      `insert into appointment_bookings (org_id, appointment_id, person_id, request_id, guest_token, status, canceled_at)
       select b.org_id, b.appointment_id, b.person_id, gen_random_uuid(), gen_random_uuid()::text, 'canceled', now()
       from appointment_bookings b cross join generate_series(1, 26) where b.org_id = $1 and b.guest_token is not null and b.id = (select min(id::text)::uuid from appointment_bookings where org_id = $1)`,
      [g.owner.orgId],
    );
    const refused = await g.ask(w.at(3, '10:00'), email());
    expect([refused.statusCode, refused.json().error.code]).toEqual([429, 'rate_limited']);
    expect((await (await openGym()).ask(w.at(3, '10:00'), email())).statusCode).toBe(201);
  });

  it('is only for types the gym has opened, and what has a price is paid at the gym', async () => {
    const g = await openGym({ priceAmount: 2500 });
    const closed = await g.addType({ name: 'Members only', priceAmount: 0 });
    const planOnly = await g.addType({ name: 'With a pack', priceAmount: null, public: true });
    expect((await g.ask(w.at(3, '09:00'), email(), { typeId: closed.id })).statusCode).toBe(404);
    expect((await w.open('GET', `${g.path}/appointment-types/${closed.id}/slots?from=${w.at(3, '09:00')}&to=${w.at(3, '10:00')}`)).statusCode).toBe(404);
    expect(await w.refusal(g.ask(w.at(3, '09:00'), email(), { typeId: planOnly.id }))).toEqual([409, 'not_online']);
    const other = await openGym();
    expect((await g.ask(w.at(3, '09:00'), email(), { typeId: other.pt.id })).statusCode).toBe(404);
    const address = email();
    expect(await w.created(g.ask(w.at(3, '09:00'), address))).toMatchObject({ dueAmount: 2500, currency: 'USD' });
    await w.mail(g.owner.orgId, address);
    expect(h.email.sent.find((m) => m.input.to.address === address)!.input.text).toContain('To be paid at the gym: $25.00.');
    expect((await w.open('GET', '/orgs/no-such-gym/appointment-types')).statusCode).toBe(404);
  });

  it('never leaves a debt with whoever the address belongs to', async () => {
    const g = await openGym({ priceAmount: 2500, lateCancelFeeAmount: 1500, noShowFeeAmount: 2000 });
    const terms = 'You can cancel at no cost until it starts.';
    expect((await w.created(w.open('GET', `${g.path}/appointment-types`))).types[0].terms).toBe(terms);
    const member = await g.member();
    const invoices = async () => (await h.db.pool.query('select status from invoices where person_id = $1 order by created_at', [member.personId])).rows.map((r) => r.status);
    const ask = async (day: number) => {
      const { token } = await w.created(g.ask(w.at(day, '09:00'), member.email));
      const { rows } = await h.db.pool.query('select id, appointment_id from appointment_bookings where guest_token = $1', [token]);
      return { token, id: rows[0].id as string, appointmentId: rows[0].appointment_id as string };
    };

    const canceledLate = await ask(3);
    await w.mail(g.owner.orgId, member.email);
    expect(h.email.sent.find((m) => m.input.to.address === member.email)!.input.text).toContain(terms);
    await w.shift(canceledLate.appointmentId, 60);
    await w.created(w.open('POST', `/appointments/${canceledLate.token}/cancel`));
    expect(await invoices()).toEqual(['void']);

    const missed = await ask(4);
    await w.shift(missed.appointmentId, -30);
    const outcome = (body: object) => w.created(w.call(g.coach, 'POST', `/appointment-bookings/${missed.id}/outcome`, body));
    await outcome({ outcome: 'no_show' });
    expect(await invoices()).toEqual(['void', 'void']);
    // Someone did come after all, and has the price to pay.
    await outcome({ outcome: 'completed' });
    expect(await invoices()).toEqual(['void', 'open']);
  });

  it('does not open a booking someone else made by its request id', async () => {
    const g = await openGym();
    const requestId = randomUUID();
    await w.created(g.book(await g.member(), w.at(3, '09:00'), undefined, { requestId }));
    expect(await w.refusal(g.ask(w.at(3, '09:00'), email(), { requestId }))).toEqual([409, 'not_online']);
  });
});

describe('messages', () => {
  it('tell the client and the coach what changed, but not the coach about their own doing', async () => {
    const g = await w.gym({ priceAmount: 0 });
    const second = await g.addCoach('Bea Coach');
    const member = await g.member();
    const booking = await w.created(g.book(member, w.at(3, '09:00')));
    expect(await w.mail(g.owner.orgId, member.email)).toEqual([expect.stringMatching(/^You are booked: Personal training, .* at 9:00 AM$/)]);
    expect(await w.inbox(g.coach)).toEqual([expect.stringMatching(/^New appointment: Personal training/)]);

    const to = (startsAt: string, coachUserId: string) => ({ startsAt, coachUserId, locationId: g.locationId });
    await w.ok(g.coach, 'POST', `/appointments/${booking.appointmentId}/move`, to(w.at(3, '10:00'), g.coach.userId));
    expect((await w.mail(g.owner.orgId, member.email)).at(-1)).toMatch(/^Moved: Personal training is now .* at 10:00 AM$/);
    expect(await w.inbox(g.coach)).toHaveLength(1);

    await w.created(w.my(member, 'POST', `/appointments/${booking.id}/reschedule`, to(w.at(4, '10:00'), second.userId)));
    expect((await w.inbox(g.coach)).at(-1)).toMatch(/^Canceled: Personal training, .* at 10:00 AM$/);
    expect(await w.inbox(second)).toEqual([expect.stringMatching(/^New appointment/)]);

    await w.created(w.my(member, 'DELETE', `/appointments/${booking.id}`));
    expect((await w.mail(g.owner.orgId, member.email)).at(-1)).toMatch(/^Canceled: /);
    expect((await w.inbox(second)).at(-1)).toMatch(/^Canceled: /);
  });

  it('leave out a coach who has left the staff, whose clients staff can still move', async () => {
    const g = await w.gym();
    const lee = await g.addCoach('Lee Coach');
    const client = await g.member();
    const inbox = async (userId: string) => w.mail(g.owner.orgId, (await h.db.pool.query('select email from users where id = $1', [userId])).rows[0].email);
    const { id } = await w.created(g.staffBook(client.personId, w.at(3, '09:00')));
    expect((await w.call(g.owner, 'DELETE', `/members/${g.coach.userId}`)).statusCode).toBe(204);
    expect((await w.ok(g.owner, 'GET', `/appointments/${id}`)).issues).toEqual(['No longer coaching']);
    const before = (await inbox(g.coach.userId)).length;
    await w.ok(g.owner, 'POST', `/appointments/${id}/move`, { coachUserId: lee.userId, locationId: g.locationId, startsAt: w.at(3, '09:00') });
    expect((await inbox(g.coach.userId)).length).toBe(before);
    expect((await inbox(lee.userId)).length).toBeGreaterThan(0);
  });

  it('that come late say nothing that is no longer true, and one news about several clients is one message', async () => {
    const g = await w.gym({ priceAmount: 0, capacity: 2 });
    const [a, b] = [await g.member(), await g.member()];
    const booking = await w.created(g.book(a, w.at(3, '09:00')));
    await w.created(g.book(b, w.at(3, '09:00')));
    await w.ok(g.owner, 'POST', `/appointments/${booking.appointmentId}/cancel`);
    expect(await w.mail(g.owner.orgId, a.email)).toEqual([expect.stringMatching(/^Canceled/)]);
    expect(await w.inbox(g.coach)).toEqual([expect.stringMatching(/^Canceled/)]);
  });
});
