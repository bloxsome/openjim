import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DomainEvent } from '@openjim/contracts';
import { loadConfig } from '../../config.js';
import { DATABASE_URL } from '../../test/databases.js';
import { systemMessages } from '../messaging/system-messages.js';
import { addMemberWithAccount, startHarness, type Harness } from '../../test/harness.js';
import { leadKit } from '../../test/leads.js';

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
});
afterAll(async () => {
  await h.close();
});
const { ok, call, publicPost, gym, newEmail, enquire, peopleOf, eventsOf, messagesOf, addSession, addLead, trialToken, addStaff } = leadKit(() => h);

const ONE_CLASS = { classes: 1, days: 14, classTypeIds: null };
const lookup = async (token: string) => (await publicPost('/trial/lookup', { token })).json();
const book = (token: string, sessionId: string) => publicPost('/trial/bookings', { token, sessionId });

describe('booking a free trial through the link', () => {
  it('books, shows on the roster as a trial, moves the lead along and confirms once', async () => {
    const g = await gym({ trial: ONE_CLASS });
    await ok(g, 'PATCH', '/message-templates/booking.confirmed', { enabled: true });
    const lead = await addLead(g);
    const sessionId = await addSession(g, 24);
    const token = await trialToken(g, lead.id);
    expect((await lookup(token)).sessions.map((s: { id: string }) => s.id)).toEqual([sessionId]);

    const booked = await book(token, sessionId);
    expect(booked.statusCode, booked.body).toBe(200);
    expect(booked.json()).toMatchObject({ classesLeft: 0, refusal: { reason: 'trial_used' }, sessions: [], bookings: [{ checkedIn: false, session: { id: sessionId, name: 'Foundations' } }] });

    const roster = await ok(g, 'GET', `/class-sessions/${sessionId}/roster`);
    expect(roster).toMatchObject([{ trial: true, status: 'booked', person: { id: lead.id } }]);
    expect(await ok(g, 'GET', `/people/${lead.id}/lead`)).toMatchObject({ stage: 'trial_booked', status: 'lead', trial: { sessionId, status: 'booked', checkedIn: false } });
    expect(await eventsOf(g, 'lead.stage_changed')).toEqual([{ personId: lead.id, from: 'new', to: 'trial_booked' }]);
    // A trial is not a membership to the rest of the system.
    expect(await eventsOf(g, 'subscription.started')).toEqual([]);
    expect(await eventsOf(g, 'lead.converted')).toEqual([]);
    await h.processEvents(g.orgId);
    expect(await messagesOf(g, 'lead.trial_booked')).toHaveLength(1);
    expect(await messagesOf(g, 'booking.confirmed')).toHaveLength(0);

  });

  it('needs the waiver signed first', async () => {
    const g = await gym({ trial: ONE_CLASS });
    const waiver = await ok(g, 'POST', '/documents', { name: 'Liability waiver', body: 'I accept the risks.', required: true });
    const lead = await addLead(g);
    const sessionId = await addSession(g, 24);
    const token = await trialToken(g, lead.id);
    expect((await lookup(token)).documents).toEqual([{ id: waiver.id, name: 'Liability waiver', version: 1, body: 'I accept the risks.' }]);
    expect((await book(token, sessionId)).json().error.code).toBe('waiver_required');
    // The refusal has not used up the trial.
    const signed = await publicPost('/trial/signatures', { token, documentId: waiver.id, version: 1, signedName: 'Lena Lead' });
    expect(signed.json().documents).toEqual([]);
    expect((await book(token, sessionId)).statusCode).toBe(200);
    expect(await ok(g, 'GET', `/people/${lead.id}/signatures`)).toMatchObject([{ signedName: 'Lena Lead', version: 1 }]);
  });

  it('gives a canceled class back and reminds staff to ask', async () => {
    const g = await gym({ trial: ONE_CLASS });
    const lead = await addLead(g);
    const token = await trialToken(g, lead.id);
    const [first, second] = [await addSession(g, 24), await addSession(g, 48)];
    const { bookings } = (await book(token, first)).json();
    const canceled = await publicPost('/trial/cancellations', { token, reservationId: bookings[0].reservationId });
    expect(canceled.json()).toMatchObject({ classesLeft: 1, refusal: null, bookings: [] });
    expect((await ok(g, 'GET', `/people/${lead.id}/lead`)).followUpOn).not.toBeNull();
    expect((await book(token, second)).statusCode).toBe(200);
    // Somebody else's booking is not theirs to cancel.
    const other = await addLead(g);
    const theirs = await trialToken(g, other.id);
    const mine = (await lookup(token)).bookings[0].reservationId;
    expect((await publicPost('/trial/cancellations', { token: theirs, reservationId: mine })).statusCode).toBe(404);
  });

  it('goes on after the gym cancels the class: the message links to the trial, not to an account they do not have', async () => {
    const g = await gym({ trial: ONE_CLASS });
    await ok(g, 'PATCH', '/message-templates/booking.class_canceled_sms', { enabled: true });
    const [sessionId, next] = [await addSession(g, 24), await addSession(g, 48)];
    const lead = await addLead(g, { phone: '+15550100123' });
    expect((await book(await trialToken(g, lead.id), sessionId)).statusCode).toBe(200);
    // Booked by staff, with neither an account nor a trial.
    const guest = await addLead(g, { firstName: 'Gus' });
    await ok(g, 'POST', `/class-sessions/${sessionId}/reservations`, { personId: guest.id, override: true });
    const member = await addMemberWithAccount(h, g.orgId);
    await ok(g, 'POST', `/class-sessions/${sessionId}/reservations`, { personId: member.personId, override: true });
    await ok(g, 'POST', `/class-sessions/${sessionId}/cancel`);
    await h.processEvents(g.orgId);

    const [toLead, ...more] = await messagesOf(g, 'lead.trial_canceled');
    expect(more).toEqual([]);
    expect(toLead).toMatchObject({ person_id: lead.id, sensitive: true, subject: expect.stringContaining('Canceled: Foundations') });
    const token = /\/trial#(\S+)/.exec(toLead.body_text)![1]!;
    expect((await lookup(token)).sessions.map((s: { id: string }) => s.id)).toEqual([next]);
    expect((await book(token, next)).statusCode).toBe(200);

    const others = await messagesOf(g, 'booking.class_canceled');
    expect(others.map((m) => m.person_id).sort()).toEqual([guest.id, member.personId].sort());
    const textTo = (id: string) => others.find((m) => m.person_id === id).body_text;
    expect(textTo(guest.id)).not.toMatch(/http|Book another class/);
    expect(textTo(member.personId)).toContain('Book another class: http://localhost:3000/member');
    // Staff can read texts.
    const [sms] = (await messagesOf(g, 'booking.class_canceled_sms')).filter((m) => m.person_id === lead.id);
    expect(sms.body_text).toMatch(/is canceled\.$/);

    // The event comes again after the trial has been spent on another class.
    const { rows } = await h.db.pool.query("select * from outbox_events where org_id = $1 and type = 'class_session.canceled'", [g.orgId]);
    const event = { id: rows[0].id, type: rows[0].type, orgId: g.orgId, occurredAt: rows[0].occurred_at.toISOString(), payload: rows[0].payload } as DomainEvent;
    const config = loadConfig({ NODE_ENV: 'test', DATABASE_URL });
    await systemMessages({ db: h.db, config, messenger: h.messenger, log: { info: () => undefined, error: () => undefined } }).handle(event);
    expect(await messagesOf(g, 'booking.class_canceled')).toHaveLength(2);
  });

  it('is limited to the classes, the number and the days the gym chose', async () => {
    const g = await gym();
    const intro = await ok(g, 'POST', '/class-types', { name: 'Intro' });
    await ok(g, 'PATCH', '/lead-settings', { trial: { classes: 2, days: 7, classTypeIds: [intro.id] } });
    const lead = await addLead(g);
    const token = await trialToken(g, lead.id);
    const other = await addSession(g, 24);
    const inside = [await addSession(g, 26, { classTypeId: intro.id }), await addSession(g, 50, { classTypeId: intro.id }), await addSession(g, 52, { classTypeId: intro.id })];
    const late = await addSession(g, 24 * 8, { classTypeId: intro.id });
    expect((await lookup(token)).sessions.map((s: { id: string }) => s.id)).toEqual(inside);
    expect((await book(token, other)).json().error.code).toBe('no_membership');
    expect((await book(token, inside[0]!)).json()).toMatchObject({ classesLeft: 1 });
    expect((await book(token, late)).json().error.code).toBe('no_membership');
    expect((await book(token, inside[1]!)).json()).toMatchObject({ classesLeft: 0 });
    expect((await book(token, inside[2]!)).json().error.code).toBe('trial_used');
  });

  it('does not put anyone on a waitlist they could not see, and keeps the trial for another class', async () => {
    const g = await gym({ trial: ONE_CLASS });
    const [a, b] = [await addLead(g), await addLead(g)];
    const [ta, tb] = [await trialToken(g, a.id), await trialToken(g, b.id)];
    const small = await addSession(g, 24, { capacity: 1 });
    const answers = await Promise.all([book(ta, small), book(tb, small)]);
    expect(answers.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    expect(answers.find((r) => r.statusCode === 409)!.json().error.code).toBe('class_full');
    const loser = answers[0]!.statusCode === 409 ? ta : tb;
    expect(await lookup(loser)).toMatchObject({ refusal: null, sessions: [] });
    expect((await book(loser, await addSession(g, 30))).statusCode).toBe(200);
  });
});

describe('one trial per person', () => {
  it('holds against enquiring again, another spelling of the address and two requests at once', async () => {
    const g = await gym({ trial: ONE_CLASS });
    const email = newEmail();
    await enquire(g, { email });
    const [person] = await peopleOf(g);
    const token = await trialToken(g, person.id);
    const sessions = [await addSession(g, 24), await addSession(g, 26), await addSession(g, 28)];
    const answers = await Promise.all(sessions.map((id) => book(token, id)));
    expect(answers.filter((r) => r.statusCode === 200)).toHaveLength(1);

    // The same mailbox under a tag makes a second profile, but not a second trial.
    await enquire(g, { email: email.replace('@', '+again@').toUpperCase() });
    await h.db.pool.query("update messages set created_at = now() - interval '2 days' where org_id = $1", [g.orgId]);
    await enquire(g, { email });
    await h.processEvents(g.orgId);
    const again = (await peopleOf(g)).find((p) => p.email.includes('+AGAIN'));
    expect((await call(g, 'POST', `/people/${again.id}/trial-link`)).json().error).toEqual({ code: 'trial_used', message: 'The free trial has been used.' });
    expect((await call(g, 'POST', `/people/${again.id}/trial`, { sessionId: sessions[2] })).json().error.code).toBe('trial_used');
    expect(await messagesOf(g, 'lead.enquiry_received')).toHaveLength(2);
  });

  it('lets one of two profiles with the same mailbox through when both book at once', async () => {
    const g = await gym({ trial: ONE_CLASS });
    const email = newEmail();
    const [a, b] = [await addLead(g, { email }), await addLead(g, { email: email.replace('@', '+2@') })];
    const [ta, tb] = [await trialToken(g, a.id), await trialToken(g, b.id)];
    const [s1, s2] = [await addSession(g, 24), await addSession(g, 26)];
    const answers = await Promise.all([book(ta, s1), book(tb, s2)]);
    expect(answers.map((r) => r.statusCode).sort()).toEqual([200, 409]);
  });

  it('stays used after the trial has run out', async () => {
    const g = await gym({ trial: { classes: 3, days: 14, classTypeIds: null } });
    const lead = await addLead(g);
    const token = await trialToken(g, lead.id);
    await book(token, await addSession(g, 24));
    await h.db.pool.query("update subscriptions set current_period_end = now() - interval '1 hour' where person_id = $1", [lead.id]);
    expect((await lookup(token)).refusal.reason).toBe('trial_ended');
    expect((await book(token, await addSession(g, 26))).json().error.code).toBe('trial_ended');
  });

  it('is only for people who are not and were not members', async () => {
    const g = await gym({ trial: ONE_CLASS });
    const sessionId = await addSession(g, 24);
    const member = await addMemberWithAccount(h, g.orgId, 'active');
    expect((await call(g, 'POST', `/people/${member.personId}/trial`, { sessionId })).json().error.code).toBe('trial_member');
    const lead = await addLead(g);
    const token = await trialToken(g, lead.id);
    await ok(g, 'PATCH', `/people/${lead.id}`, { status: 'active' });
    expect((await publicPost('/trial/lookup', { token })).json().error.message).toContain('Sign in');
    await ok(g, 'PATCH', `/people/${lead.id}`, { status: 'lead' });
    expect((await book(token, sessionId)).json().error.code).toBe('trial_member');
  });
});

describe('the link', () => {
  it('stops working when the address changes, when it expires and for other gyms', async () => {
    const g = await gym({ trial: ONE_CLASS });
    const lead = await addLead(g);
    const token = await trialToken(g, lead.id);
    expect((await publicPost('/trial/lookup', { token: 'made-up' })).statusCode).toBe(404);
    await ok(g, 'PATCH', `/people/${lead.id}`, { email: newEmail() });
    expect((await publicPost('/trial/lookup', { token })).statusCode).toBe(404);
    const fresh = await trialToken(g, lead.id);
    const elsewhere = await gym({ trial: ONE_CLASS });
    expect((await book(fresh, await addSession(elsewhere, 24))).statusCode).toBe(404);
    await h.db.pool.query("update trial_links set expires_at = now() - interval '1 second' where person_id = $1", [lead.id]);
    expect((await publicPost('/trial/lookup', { token: fresh })).statusCode).toBe(404);
  });
});

describe('staff', () => {
  it('book a trial for a lead, with the waiver left for arrival when they say so', async () => {
    const g = await gym({ trial: ONE_CLASS });
    await ok(g, 'POST', '/documents', { name: 'Liability waiver', body: 'I accept the risks.', required: true });
    const lead = await addLead(g, { email: undefined });
    // Soon enough for check-in to be open.
    const sessionId = await addSession(g, 0.1);
    const coach = await addStaff(g, 'Coach');
    expect((await call(coach, 'POST', `/people/${lead.id}/trial`, { sessionId })).json().error.code).toBe('waiver_required');
    expect(await ok(coach, 'POST', `/people/${lead.id}/trial`, { sessionId, signLater: true })).toMatchObject({ stage: 'trial_booked', trial: { sessionId } });
    const checkin = await call(g, 'POST', '/checkins', { sessionId, personId: lead.id });
    expect(checkin.json().error.code).toBe('waiver_required');
    const messages = await messagesOf(g, 'lead.trial_booked');
    expect(messages).toMatchObject([{ status: 'skipped', detail: 'No email address on file' }]);
  });

  it('never see the trial among the plans, and nobody can buy it', async () => {
    const g = await gym({ trial: ONE_CLASS });
    const { rows } = await h.db.pool.query('select id from plans where org_id = $1 and trial', [g.orgId]);
    const planId = rows[0].id;
    expect(await ok(g, 'GET', '/plans')).toEqual([]);
    expect((await call(g, 'PATCH', `/plans/${planId}`, { active: false })).statusCode).toBe(404);
    const member = await addMemberWithAccount(h, g.orgId, 'active');
    const bought = await call(g, 'POST', `/people/${member.personId}/subscriptions`, { requestId: randomUUID(), planId, payment: { type: 'manual' } });
    expect(bought.json().error.message).toBe('This plan is not for sale');
    const mine = await h.app.inject({ url: `/v1/my/orgs/${g.orgId}/plans`, headers: member.headers });
    expect(mine.json()).toEqual([]);
  });

  it('switch trials off without taking away the ones that have begun', async () => {
    const g = await gym({ trial: { classes: 2, days: 14, classTypeIds: null } });
    const [begun, waiting] = [await addLead(g), await addLead(g)];
    const [tBegun, tWaiting] = [await trialToken(g, begun.id), await trialToken(g, waiting.id)];
    const [s1, s2] = [await addSession(g, 24), await addSession(g, 26)];
    await book(tBegun, s1);
    expect((await ok(g, 'PATCH', '/lead-settings', { trial: null })).trial).toBeNull();
    expect((await book(tWaiting, s2)).json().error.code).toBe('trial_off');
    expect((await book(tBegun, s2)).statusCode).toBe(200);
  });
});
