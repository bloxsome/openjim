import { describe, expect, it } from 'vitest';
import { addMemberWithAccount, refusal, startHarness, harnessForFile } from '../../test/harness.js';
import { leadKit } from '../../test/leads.js';

const h = harnessForFile();
const { ok, call, publicPost, gym, formToken, newEmail, enquire, peopleOf, eventsOf, messagesOf, addLead, addStaff } = leadKit(h);

const form = (slug: string, headers = {}) => h.app.inject({ url: `/v1/public/orgs/${slug}/enquiry-form`, headers });

describe('sending the form', () => {
  it('creates a lead with where they came from, and records only the consent that was given', async () => {
    const g = await gym();
    const email = newEmail();
    const res = await enquire(g, {
      email, phone: '555 0100 200', message: 'Do you have\nbeginner classes?', marketingOptIn: true,
      source: ' insta\ngram ', medium: 'cpc', campaign: 'spring', referrer: 'https://www.example.com/offers?session=secret#x',
    });
    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({ received: true });
    await enquire(g, { phone: '555 0100 201' });

    const [person, silent] = await peopleOf(g);
    expect(person).toMatchObject({ email, status: 'lead', lead_stage: 'new', lead_source: 'insta gram', user_id: null });
    expect(person.lead_campaign).toEqual({ medium: 'cpc', campaign: 'spring', referrer: 'www.example.com/offers' });
    expect(silent.lead_source).toBe('Enquiry form');
    const { rows: consents } = await h.db.pool.query('select person_id, channel, category, granted, source from message_consents where org_id = $1 order by channel', [g.orgId]);
    expect(consents).toEqual(['email', 'sms'].map((channel) => ({ person_id: person.id, channel, category: 'marketing', granted: true, source: 'enquiry' })));
    expect((await eventsOf(g, 'lead.created'))[0]).toEqual({ personId: person.id, source: 'insta gram' });
    const [lead] = await ok(g, 'GET', '/leads?source=insta%20gram');
    expect(lead.enquiry.message).toBe('Do you have\nbeginner classes?');
  });

  it('answers the same for someone the gym knows and changes nothing on their profile', async () => {
    const g = await gym();
    const member = await addMemberWithAccount(h, g.orgId, 'active');
    const [before] = await peopleOf(g);
    const known = await enquire(g, { email: member.email.toUpperCase(), firstName: 'Mallory', lastName: 'Else', phone: '555 0100 999', marketingOptIn: true, source: 'evil' });
    const unknown = await enquire(g);
    expect([known.statusCode, known.body]).toEqual([unknown.statusCode, unknown.body]);

    const [after] = await peopleOf(g);
    expect({ ...after, follow_up_on: null }).toEqual(before);
    expect(after.follow_up_on).not.toBeNull();
    const { rows } = await h.db.pool.query('select 1 from message_consents where org_id = $1', [g.orgId]);
    expect(rows).toHaveLength(0);
    expect(await eventsOf(g, 'lead.created')).toHaveLength(1);
    // Staff see exactly what was typed.
    const entry = (await ok(g, 'GET', `/people/${member.personId}/timeline`)).find((e: { kind: string }) => e.kind === 'enquiry');
    expect(entry.enquiry).toMatchObject({ name: 'Mallory Else', phone: '555 0100 999', marketingOptIn: true, source: 'evil' });
  });

  it('reopens a lost lead instead of adding a second one, and keeps an earlier follow-up date', async () => {
    const g = await gym();
    const lead = await addLead(g);
    await ok(g, 'PATCH', `/people/${lead.id}/lead`, { stage: 'lost', lostReason: 'Too far', followUpOn: '2020-01-02' });
    expect((await enquire(g, { email: lead.email })).statusCode).toBe(202);
    expect(await ok(g, 'GET', `/people/${lead.id}/lead`)).toMatchObject({ stage: 'new', lostReason: null, followUpOn: '2020-01-02' });
    expect(await peopleOf(g)).toHaveLength(1);
  });

  it('makes one lead of the same address sent many times at once', async () => {
    const g = await gym();
    const email = newEmail();
    const answers = await Promise.all(Array.from({ length: 6 }, () => enquire(g, { email })));
    expect(answers.map((a) => a.statusCode)).toEqual(Array(6).fill(202));
    expect(await peopleOf(g)).toHaveLength(1);
  });

  it('asks for the fields the gym requires and ignores the ones it switched off', async () => {
    const g = await gym({ phoneField: 'required', messageField: 'off' });
    expect((await form(g.slug)).json()).toMatchObject({ phone: 'required', message: 'off', trial: false });
    expect((await enquire(g, { phone: ' ' })).json().error.message).toBe('Enter your phone number');
    expect((await enquire(g, { phone: '555 0100', message: 'hello' })).statusCode).toBe(202);
    expect((await ok(g, 'GET', '/leads'))[0].enquiry.message).toBeNull();
    await ok(g, 'PATCH', '/lead-settings', { messageField: 'required' });
    expect((await enquire(g, { phone: '555 0100' })).json().error.message).toBe('Enter a message');
  });

  it('is closed until the gym opens it', async () => {
    const g = await gym({ formEnabled: false });
    expect((await form(g.slug)).statusCode).toBe(404);
    expect((await enquire(g)).statusCode).toBe(404);
    expect((await form('no-such-gym')).json()).toEqual((await form(g.slug)).json());
  });
});

describe('keeping bots out', () => {
  it('refuses forms sent too fast, too late, forged or for another gym', async () => {
    const g = await gym();
    const other = await gym();
    const send = async (token: string) => (await enquire(g, { token })).json().error?.code;
    expect(await send((await form(g.slug)).json().token)).toBe('form_too_fast');
    expect(await send(await formToken(g, 25 * 3600))).toBe('form_expired');
    expect(await send(await formToken(other))).toBe('form_expired');
    const [issued, id] = (await formToken(g)).split('.');
    expect(await send(`${issued}.${id}.forged`)).toBe('form_expired');
    expect(await send('nonsense')).toBe('form_expired');
    expect(await peopleOf(g)).toHaveLength(0);
  });

  it('takes a form once, also when it is sent twice at the same time', async () => {
    const g = await gym();
    const token = await formToken(g);
    const form = { token, email: newEmail(), message: 'Do you have a creche?' };
    const answers = await Promise.all([enquire(g, form), enquire(g, form), enquire(g, form)]);
    expect(answers.map((a) => a.statusCode)).toEqual([202, 202, 202]);
    // A correction is not taken for what was sent before. The answer is the same for someone the gym knows.
    for (const change of [{ email: newEmail() }, { message: 'Do you have parking?' }, { marketingOptIn: true }]) {
      expect(await refusal(enquire(g, { ...form, ...change }))).toEqual([409, 'already_sent']);
    }
    await ok(g, 'PATCH', '/lead-settings', { messageField: 'off' });
    expect((await enquire(g, form)).statusCode).toBe(202);
    expect(await peopleOf(g)).toHaveLength(1);
  });

  it('drops what fills in the hidden field without saying so', async () => {
    const g = await gym();
    expect((await enquire(g, { website: 'https://spam.example' })).json()).toEqual({ received: true });
    expect(await peopleOf(g)).toHaveLength(0);
  });

  it('refuses names that a mail program would turn into a link', async () => {
    const g = await gym();
    for (const firstName of ['Win at spam.example', 'https://spam', 'Lena<b>', 'Prize 100']) expect((await enquire(g, { firstName })).statusCode).toBe(400);
    for (const firstName of ['José-María', "D'Arcy", 'J. R.', '美香']) expect((await enquire(g, { firstName })).statusCode).toBe(202);
  });

  it('stops at 30 enquiries an hour for one gym, whatever address they come from', async () => {
    const g = await gym();
    await Promise.all(Array.from({ length: 34 }, (_, i) => enquire(g, {}, { 'x-forwarded-for': `10.0.0.${i}` })));
    expect(await peopleOf(g)).toHaveLength(30);
    const refused = await enquire(g);
    expect(refused.statusCode).toBe(429);
    expect(refused.json().error.message).toContain('contact the gym');
    // Yesterday's do not count.
    await h.db.pool.query("update person_activities set created_at = now() - interval '25 hours' where org_id = $1", [g.orgId]);
    expect((await enquire(g)).statusCode).toBe(202);
  });

  it('limits how fast one address can send', async () => {
    const strict = await startHarness({ env: { AUTH_RATE_LIMIT_PER_MINUTE: '2' } });
    try {
      const send = () => strict.app.inject({ method: 'POST', url: '/v1/public/orgs/nowhere/enquiries', payload: { token: 'x', firstName: 'A', lastName: 'B', email: 'a@example.com' } });
      expect([(await send()).statusCode, (await send()).statusCode, (await send()).statusCode]).toEqual([404, 404, 429]);
    } finally {
      await strict.close();
    }
  });
});

describe('messages about enquiries', () => {
  it('replies once a day to one address and tells the chosen staff every time', async () => {
    const g = await gym();
    const coach = await addStaff(g, 'Coach');
    const former = await addStaff(g, 'Coach');
    await ok(g, 'PATCH', '/lead-settings', { notifyUserIds: [g.userId, coach.userId, former.userId] });
    await h.db.pool.query('delete from org_members where org_id = $1 and user_id = $2', [g.orgId, former.userId]);
    const email = newEmail();
    await enquire(g, { email, message: 'Call [me](https://spam.example)' });
    await enquire(g, { email });
    // Delivered twice, as the queue may.
    const twice = await startHarness();
    await Promise.all([h.processEvents(g.orgId), twice.processEvents(g.orgId)]);
    await twice.close();

    const replies = await messagesOf(g, 'lead.enquiry_received');
    expect(replies).toHaveLength(1);
    expect(replies[0]).toMatchObject({ recipient: email, category: 'transactional', status: 'queued' });
    expect(replies[0].body_text).not.toContain('spam');
    const notices = await messagesOf(g, 'lead.staff_notice');
    expect(notices).toHaveLength(4);
    expect(notices.every((n) => n.person_id === null)).toBe(true);
    expect(notices.filter((n) => n.recipient === g.email)).toHaveLength(2);
    const bodies = notices.map((n) => n.body_text).join();
    expect(bodies).toContain('This is a new lead.');
    expect(bodies).toContain('You already have a profile for this email address.');
    expect(notices.map((n) => n.body_html).join()).not.toContain('href="https://spam.example');
  });

  it('sends new leads the link to a free trial when there is one, and members a plain reply', async () => {
    const g = await gym({ trial: { classes: 1, days: 14, classTypeIds: null } });
    const member = await addMemberWithAccount(h, g.orgId, 'active');
    const email = newEmail();
    await enquire(g, { email });
    await enquire(g, { email: member.email });
    await h.processEvents(g.orgId);
    expect((await messagesOf(g, 'lead.trial_invite')).map((m) => m.recipient)).toEqual([email]);
    expect((await messagesOf(g, 'lead.enquiry_received')).map((m) => m.recipient)).toEqual([member.email]);
    await h.deliverMessages(g.orgId);
    const sent = h.email.sent.find((s) => s.input.to.address === email)!;
    const token = /\/trial#([\w-]+)/.exec(sent.input.text)![1]!;
    expect((await publicPost('/trial/lookup', { token })).json()).toMatchObject({ firstName: 'Lena', classesLeft: 1, refusal: null });
  });

  it('stops telling staff during a flood', async () => {
    const g = await gym();
    await Promise.all(Array.from({ length: 25 }, () => enquire(g)));
    await h.processEvents(g.orgId);
    expect(await messagesOf(g, 'lead.staff_notice')).toHaveLength(20);
    expect(await messagesOf(g, 'lead.enquiry_received')).toHaveLength(25);
  });
});

describe('use on other websites', () => {
  it('lets only the listed websites read the answers, without cookies', async () => {
    const g = await gym({ embedOrigins: ['www.example.com', 'https://WWW.example.com/contact?x=1', 'http://localhost:8080'] });
    expect((await form(g.slug)).json().embedOrigins).toEqual(['https://www.example.com', 'http://localhost:8080']);
    const allowed = { origin: 'https://www.example.com' };
    for (const res of [
      await form(g.slug, allowed),
      await enquire(g, {}, allowed),
      await enquire(g, { token: 'bad' }, allowed),
      await enquire(g, { email: 'not an address' }, allowed),
      await h.app.inject({ method: 'OPTIONS', url: `/v1/public/orgs/${g.slug}/enquiries`, headers: allowed }),
    ]) {
      expect(res.headers['access-control-allow-origin']).toBe('https://www.example.com');
      expect(res.headers['access-control-allow-credentials']).toBeUndefined();
    }
    for (const origin of ['https://example.com', 'http://www.example.com', 'https://www.example.com.evil.example', 'null']) {
      expect((await form(g.slug, { origin })).headers['access-control-allow-origin']).toBeUndefined();
    }
    // Nothing else opens up for them.
    const join = await h.app.inject({ url: `/v1/public/orgs/${g.slug}`, headers: allowed });
    expect(join.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('refuses anything that is not one exact website', async () => {
    const g = await gym();
    for (const origin of ['*', 'https://*.example.com', 'http://www.example.com', "https://a.example 'unsafe-inline'", 'javascript:alert(1)', 'https://a.example; script-src *', 'data:text/html,x', 'localhostx']) {
      const res = await call(g, 'PATCH', '/lead-settings', { embedOrigins: [origin] });
      expect(res.statusCode, origin).toBe(400);
    }
    expect((await ok(g, 'GET', '/lead-settings')).embedOrigins).toEqual([]);
  });
});
