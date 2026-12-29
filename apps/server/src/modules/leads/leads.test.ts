import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { refusal, registerOwner, harnessForFile } from '../../test/harness.js';
import { leadKit } from '../../test/leads.js';

const h = harnessForFile();
const { ok, call, gym, addLead, eventsOf, enquire, addSession, addStaff } = leadKit(h);

type Entry = { kind: string; at: string; body: string | null; by: string | null; stage: object | null };
const today = () => new Date().toISOString().slice(0, 10);

describe('working a lead', () => {
  it('moves through the stages, with an event and a line on the timeline for each step', async () => {
    const g = await gym();
    const lead = await addLead(g, { leadSource: 'Walk-in' });
    expect(await ok(g, 'GET', `/people/${lead.id}/lead`)).toMatchObject({ stage: 'new', source: 'Walk-in', owner: null });
    expect(await eventsOf(g, 'lead.created')).toEqual([{ personId: lead.id, source: 'Walk-in' }]);

    const note = { requestId: randomUUID(), kind: 'note', body: 'Used to row' };
    await ok(g, 'POST', `/people/${lead.id}/activities`, note);
    expect((await ok(g, 'POST', `/people/${lead.id}/activities`, note)).stage).toBe('new');
    for (const change of [{ body: 'Used to swim' }, { kind: 'call' }, { followUpOn: '2030-05-01' }]) {
      expect(await refusal(call(g, 'POST', `/people/${lead.id}/activities`, { ...note, ...change }))).toEqual([409, 'already_sent']);
    }
    expect((await call(g, 'POST', `/people/${(await addLead(g)).id}/activities`, note)).statusCode).toBe(409);
    const called = await ok(g, 'POST', `/people/${lead.id}/activities`, { requestId: randomUUID(), kind: 'call', body: 'Will think about it', followUpOn: '2030-05-01' });
    expect(called).toMatchObject({ stage: 'contacted', followUpOn: '2030-05-01' });

    const owned = await ok(g, 'PATCH', `/people/${lead.id}/lead`, { ownerUserId: g.userId, source: 'Friend' });
    expect(owned).toMatchObject({ owner: { id: g.userId, name: 'Olive Owner' }, source: 'Friend', stage: 'contacted' });
    const lost = await ok(g, 'PATCH', `/people/${lead.id}/lead`, { stage: 'lost', lostReason: 'Too expensive' });
    expect(lost).toMatchObject({ stage: 'lost', lostReason: 'Too expensive', followUpOn: null });
    expect((await ok(g, 'PATCH', `/people/${lead.id}/lead`, { stage: 'contacted' })).lostReason).toBeNull();

    expect((await eventsOf(g, 'lead.stage_changed')).map((e) => `${e.from}>${e.to}`)).toEqual(['new>contacted', 'contacted>lost', 'lost>contacted']);
    const entries: Entry[] = await ok(g, 'GET', `/people/${lead.id}/timeline`);
    expect(entries.map((e) => e.kind).sort()).toEqual(['call', 'note', 'stage', 'stage', 'stage']);
    expect(entries.find((e) => e.kind === 'note')).toMatchObject({ body: 'Used to row', by: 'Olive Owner' });
    expect(entries.map((e) => e.stage)).toContainEqual({ from: 'contacted', to: 'lost', reason: 'Too expensive' });
  });

  it('takes messages from several staff at once', async () => {
    const g = await gym();
    for (let round = 0; round < 5; round++) {
      const lead = await addLead(g);
      const write = () => call(g, 'POST', `/people/${lead.id}/messages`, { requestId: randomUUID(), message: { channel: 'email', subject: 'Hello', body: 'Come and visit' } });
      expect((await Promise.all([write(), write(), write()])).map((r) => r.statusCode)).toEqual([202, 202, 202]);
      const changes = (await eventsOf(g, 'lead.stage_changed')).filter((e) => e.personId === lead.id);
      expect(changes).toHaveLength(1);
    }
  });

  it('counts a personal message as contact', async () => {
    const g = await gym();
    const lead = await addLead(g);
    await ok(g, 'POST', `/people/${lead.id}/messages`, { requestId: randomUUID(), message: { channel: 'email', subject: 'Hello', body: 'Come and visit' } });
    expect((await ok(g, 'GET', `/people/${lead.id}/lead`)).stage).toBe('contacted');
    const entries: Entry[] = await ok(g, 'GET', `/people/${lead.id}/timeline`);
    expect(entries.find((e) => e.kind === 'message')).toMatchObject({ by: 'Olive Owner', message: { channel: 'email', subject: 'Hello' } });
    // A coach may see the person but not their messages.
    const coach = await addStaff(g, 'Coach');
    expect((await ok(coach, 'GET', `/people/${lead.id}/timeline`)).map((e: Entry) => e.kind)).toEqual(['stage']);
  });

  it('is won by becoming a member, by hand or by buying, and keeps the timeline', async () => {
    const g = await gym({ trial: { classes: 1, days: 7, classTypeIds: null } });
    const plan = await ok(g, 'POST', '/plans', { name: 'Unlimited', kind: 'recurring', priceAmount: 10000, currency: 'USD', intervalUnit: 'month', intervalCount: 1 });
    const [byHand, buyer] = [await addLead(g), await addLead(g)];
    await ok(g, 'POST', `/people/${buyer.id}/trial`, { sessionId: await addSession(g, 24) });
    await ok(g, 'POST', `/people/${buyer.id}/activities`, { requestId: randomUUID(), kind: 'note', body: 'Loved it', followUpOn: today() });
    await ok(g, 'PATCH', `/people/${byHand.id}`, { status: 'active' });
    await ok(g, 'POST', `/people/${buyer.id}/subscriptions`, { requestId: randomUUID(), planId: plan.id, payment: { type: 'manual' } });

    expect((await eventsOf(g, 'lead.converted')).map((e) => e.personId).sort()).toEqual([byHand.id, buyer.id].sort());
    expect(await ok(g, 'GET', `/people/${buyer.id}/lead`)).toMatchObject({ stage: 'won', status: 'active', followUpOn: null });
    const kinds = (await ok(g, 'GET', `/people/${buyer.id}/timeline`)).map((e: Entry) => e.kind);
    expect(new Set(kinds)).toEqual(new Set(['converted', 'note', 'stage', 'booking', 'message']));
    expect((await ok(g, 'GET', '/leads?stage=won')).map((l: { id: string }) => l.id).sort()).toEqual([byHand.id, buyer.id].sort());
    expect((await call(g, 'PATCH', `/people/${buyer.id}/lead`, { stage: 'lost' })).statusCode).toBe(409);
    expect((await call(g, 'PATCH', `/people/${buyer.id}/lead`, { stage: 'won' })).statusCode).toBe(400);
  });

  it('checks what it is given', async () => {
    const g = await gym();
    const lead = await addLead(g);
    const outsider = await registerOwner(h);
    expect((await call(g, 'PATCH', `/people/${lead.id}/lead`, { ownerUserId: outsider.userId })).json().error.message).toBe('The owner must be a staff member');
    expect((await call(g, 'PATCH', `/people/${lead.id}/lead`, { lostReason: 'Moved' })).statusCode).toBe(400);
  });
});

describe('the lead list', () => {
  it('filters by stage, source, owner and due follow-ups, with matching counts', async () => {
    const g = await gym();
    const [a, b, c, d] = [
      await addLead(g, { leadSource: 'Walk-in' }), await addLead(g, { leadSource: 'Friend' }), await addLead(g, { leadSource: 'Friend' }),
      await addLead(g, { status: 'inactive' }),
    ];
    await ok(g, 'PATCH', `/people/${a.id}/lead`, { ownerUserId: g.userId, followUpOn: '2020-01-01' });
    await ok(g, 'PATCH', `/people/${b.id}/lead`, { stage: 'contacted', followUpOn: '2099-01-01' });
    await ok(g, 'PATCH', `/people/${c.id}/lead`, { stage: 'lost' });
    // A former member who writes in needs an answer too.
    await enquire(g, { email: d.email });
    const ids = async (query: string) => (await ok(g, 'GET', `/leads${query}`)).map((l: { id: string }) => l.id);
    expect(await ids('')).toEqual([b.id, a.id]);
    expect(await ids('?stage=lost')).toEqual([c.id]);
    expect(await ids('?source=Friend')).toEqual([b.id]);
    expect(await ids(`?ownerId=${g.userId}`)).toEqual([a.id]);
    expect(await ids('?ownerId=none')).toEqual([b.id]);
    expect(await ids('?due=true')).toEqual([a.id, d.id]);
    expect(await ids('?limit=1&offset=1')).toEqual([a.id]);
    expect(await ok(g, 'GET', '/leads/summary')).toEqual({
      today: today(), stages: { new: 1, contacted: 1, trial_booked: 0, lost: 1, won: 0 }, due: 2, sources: ['Friend', 'Walk-in'],
    });
    expect((await ok(g, 'GET', '/leads/summary?source=Friend')).stages).toMatchObject({ new: 0, contacted: 1, lost: 1 });
  });

  it('points out others with the same phone number, however it is written', async () => {
    const g = await gym();
    const a = await addLead(g, { phone: '+1 (555) 010-0200' });
    const b = await addLead(g, { phone: '555.010.0200', firstName: 'Lenny' });
    await addLead(g, { phone: '12' });
    await addLead(g, { phone: '12' });
    expect((await ok(g, 'GET', `/people/${a.id}/lead`)).samePhone).toEqual([{ id: b.id, name: 'Lenny Lead' }]);
    expect((await ok(g, 'GET', '/leads')).filter((l: { samePhone: object[] }) => l.samePhone.length)).toHaveLength(2);
  });
});

describe('access', () => {
  it('follows the roles', async () => {
    const g = await gym({ trial: { classes: 1, days: 7, classTypeIds: null } });
    const lead = await addLead(g);
    const [coach, desk] = [await addStaff(g, 'Coach'), await addStaff(g, 'Front desk')];
    const status = async (actor: typeof coach, method: 'GET' | 'POST' | 'PATCH', path: string, payload?: object) => (await call(actor, method, path, payload)).statusCode;
    const note = () => ({ requestId: randomUUID(), kind: 'note', body: 'x' });
    expect(await status(coach, 'GET', '/leads')).toBe(200);
    expect(await status(coach, 'PATCH', `/people/${lead.id}/lead`, { stage: 'lost' })).toBe(403);
    expect(await status(coach, 'POST', `/people/${lead.id}/activities`, note())).toBe(403);
    expect(await status(coach, 'POST', `/people/${lead.id}/trial-link`)).toBe(403);
    expect(await status(desk, 'POST', `/people/${lead.id}/activities`, note())).toBe(201);
    expect(await status(desk, 'POST', `/people/${lead.id}/trial-link`)).toBe(201);
    expect(await status(desk, 'GET', '/lead-settings')).toBe(403);
    expect(await status(desk, 'PATCH', '/lead-settings', { formEnabled: false })).toBe(403);
  });

  it('stops at the edge of the gym', async () => {
    const [g, other] = [await gym({ trial: { classes: 1, days: 7, classTypeIds: null } }), await gym({ trial: { classes: 1, days: 7, classTypeIds: null } })];
    const lead = await addLead(g);
    const sessionId = await addSession(other, 24);
    const requests: Array<['GET' | 'POST' | 'PATCH', string, object?]> = [
      ['GET', '/lead'], ['GET', '/timeline'], ['GET', '/trial'], ['PATCH', '/lead', { stage: 'lost' }], ['POST', '/trial-link'], ['POST', '/trial', { sessionId }],
      ['POST', '/activities', { requestId: randomUUID(), kind: 'note', body: 'x' }],
    ];
    for (const [method, path, body] of requests) expect((await call(other, method, `/people/${lead.id}${path}`, body)).statusCode, path).toBe(404);
    expect(await ok(other, 'GET', '/leads')).toEqual([]);
    const foreignType = await ok(g, 'POST', '/class-types', { name: 'Intro' });
    expect((await call(other, 'PATCH', '/lead-settings', { trial: { classes: 1, days: 7, classTypeIds: [foreignType.id] } })).statusCode).toBe(400);
  });
});
