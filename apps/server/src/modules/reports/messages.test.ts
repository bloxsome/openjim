import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startHarness, type Harness } from '../../test/harness.js';
import { figuresOf, reportingGym, table, type Report, type ReportingGym } from '../../test/reporting.js';

/** Messages a gym in New York sent in March 2024. */
let h: Harness;
let g: ReportingGym;
let march: Report;

const MARCH = { from: '2024-03-01', to: '2024-03-31' };
const noon = '2024-03-15T16:00:00Z';

beforeAll(async () => {
  h = await startHarness();
  g = await reportingGym(h);
  const personId = await g.person('Ann');
  const template = await g.insert('message_templates', { name: 'We miss you', channel: 'email', category: 'marketing', subject: 'Hi', body: 'Hi' });
  const automation = await g.insert('automations', { name: 'Win back', trigger: '{}', conditions: '{}', steps: '[]' });
  const broadcast = await g.insert('broadcasts', { request_id: randomUUID(), name: 'Holiday hours', channel: 'email', subject: 'Hi', body: 'Hi', filter: '{}' });
  const message = (status: string, fields: Record<string, unknown> = {}) =>
    g.insert('messages', {
      person_id: personId, channel: 'email', category: 'marketing', recipient: 'secret@example.com', subject: 'Private subject', body_text: 'Private text', idempotency_key: randomUUID(), status, sent_at: noon,
      ...fields,
    });
  const opened = { template_id: template, automation_id: automation };
  await message('delivered', opened);
  const left = await message('delivered', opened);
  await message('bounced', opened);
  await message('complained', opened);
  await message('sent', { template_key: 'lead.trial_booked', channel: 'sms' });
  await message('delivered', { broadcast_id: broadcast });
  await message('sent');
  // The template is gone.
  await message('sent', { template_id: randomUUID() });
  // Only says again what an email said.
  await message('delivered', { channel: 'push', category: 'transactional', recipient: 'OpenJim app', user_id: g.owner.userId, push_kind: 'reminders', push_link: '{}' });
  // Never left the building.
  for (const status of ['queued', 'skipped', 'failed', 'canceled']) await message(status, { sent_at: null });
  // The last half hour of February and the first of April.
  await message('sent', { sent_at: '2024-03-01T04:30:00Z' });
  await message('sent', { sent_at: '2024-04-01T04:30:00Z' });
  // Leaving in two clicks is still one message, and coming back does not undo it.
  for (const [granted, source, messageId] of [[false, 'unsubscribe_link', left], [false, 'unsubscribe_link', left], [true, 'member', null], [false, 'staff', null]]) {
    await h.db.pool.query("insert into message_consents (org_id, person_id, channel, category, granted, source, message_id) values ($1, $2, 'email', 'marketing', $3, $4, $5)", [
      g.owner.orgId, personId, granted, source, messageId,
    ]);
  }
  march = await g.report('messages', MARCH);
});

afterAll(() => h.close());

it('counts what was sent in the period and what became of it', () => {
  expect(figuresOf(march)).toEqual({
    messages_sent: [8, 1],
    messages_delivered: [4, 0],
    delivery_rate: [0.5, null],
    messages_bounced: [1, 0],
    messages_complained: [1, 0],
    messages_unsubscribed: [1, 0],
  });
});

it('breaks that down by template, automation and broadcast', () => {
  const columns = ['name', 'channel', 'messages_sent', 'messages_delivered', 'messages_bounced', 'messages_unsubscribed'];
  expect(table(march, 'templates', columns)).toEqual([
    ['We miss you', 'Email', 4, 3, 1, 1],
    ['Broadcasts', 'Email', 1, 1, 0, 0],
    ['Deleted templates', 'Email', 1, 0, 0, 0],
    ['Free trial booked', 'Text', 1, 0, 0, 0],
    ['Written by hand', 'Email', 1, 0, 0, 0],
  ]);
  expect(table(march, 'automations', columns)).toEqual([['Win back', 'Email', 4, 3, 1, 1]]);
  expect(table(march, 'broadcasts', columns)).toEqual([['Holiday hours', 'Email', 1, 1, 0, 0]]);
});

it('says nothing about who a message went to or what was in it', async () => {
  const file = await g.csv('messages', 'automations', MARCH);
  expect(file.body).toBe('\uFEFFAutomation,Sent as,Sent,Delivered,Delivery rate (%),Bounced,Marked as spam,Unsubscribed\r\nWin back,Email,4,3,75,1,1,1\r\n');
  expect(JSON.stringify(march)).not.toMatch(/Ann|secret@|Private/);
});
