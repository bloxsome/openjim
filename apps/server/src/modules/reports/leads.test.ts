import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Harness } from '../../test/harness.js';
import { figuresOf, reportingGym, table, type Report, type ReportingGym } from '../../test/reporting.js';
import { median } from './leads.js';

/** Leads of a gym in New York around March 2024, whose clocks went forward on the 10th. */
let h: Harness;
let g: ReportingGym;
let march: Report;

const noon = (day: string) => `2024-${day}T17:00:00Z`;

beforeAll(async () => {
  h = await startHarness();
  g = await reportingGym(h);
  const lead = async (firstName: string, since: string, fields: Record<string, unknown> = {}, stages: string[] = []) => {
    const id = await g.insert('people', { first_name: firstName, last_name: 'Lead', email: `${firstName}-${g.owner.orgId}@example.com`, status: 'lead', created_at: since, ...fields });
    for (const to of stages) {
      await h.db.pool.query("insert into person_activities (org_id, person_id, kind, data, created_at) values ($1, $2, 'stage', $3, $4)", [g.owner.orgId, id, { to }, since]);
    }
  };
  const joined = (on: string, since: string) => ({ status: 'active', lead_since: since, lead_converted_at: on });

  // An hour before March begins in New York; joins on 5 March, four and a half days later.
  await lead('Ann', '2024-03-01T04:00:00Z', joined('2024-03-05T16:00:00Z', '2024-03-01T04:00:00Z'));
  // Half an hour before it ends, in summer time.
  await lead('Ben', '2024-04-01T03:30:00Z', { lead_source: 'Google' });
  // Comes for a trial and joins after exactly ten days.
  await lead('Cat', noon('03-02'), { ...joined(noon('03-12'), noon('03-02')), lead_source: 'google' }, ['contacted', 'trial_booked']);
  await lead('Dee', noon('03-10'), { lead_source: 'Instagram', lead_stage: 'lost' }, ['trial_booked', 'lost']);
  // Joins in April.
  await lead('Eve', noon('03-15'), { ...joined(noon('04-02'), noon('03-15')), lead_source: ' ' });
  // A member in 2023 who was put back to lead in March: joining then does not count for the new start.
  await lead('Gus', '2023-01-05T12:00:00Z', { lead_since: noon('03-20'), lead_converted_at: '2023-02-05T12:00:00Z', lead_source: 'Instagram' });
  // Never a lead.
  await g.person('Hal');

  march = await g.report('leads', { from: '2024-03-01', to: '2024-03-31' });
});

afterAll(() => h.close());

describe('the leads report', () => {
  it('counts leads by the day they were added and joiners by the day they joined', () => {
    expect(figuresOf(march)).toEqual({
      new_leads: [5, 1],
      leads_won: [2, 0],
      // Cat and Eve out of five; Ann out of one
      lead_conversion: [0.4, 1],
      // Between Ann's 4.5 days and Cat's 10
      days_to_join: [7.25, null],
    });
    expect(table(march, 'waits', ['wait', 'leads'])).toEqual([['Within a day', 0], ['1 to 7 days', 1], ['7 to 30 days', 1], ['30 to 90 days', 0], ['90 days or more', 0]]);
  });

  it('follows them by source, however it was written, and by the stages they passed', () => {
    expect(table(march, 'sources', ['source', 'new_leads', 'leads_contacted', 'leads_trial', 'leads_joined', 'lead_conversion', 'leads_lost'])).toEqual([
      ['Google', 2, 1, 1, 1, 0.5, 0],
      ['Instagram', 2, 1, 1, 0, 0, 1],
      ['Not known', 1, 1, 0, 1, 1, 0],
    ]);
    expect(table(march, 'stages', ['stage', 'leads', 'share'])).toEqual([['Added', 5, 1], ['Contacted', 3, 0.6], ['Booked a trial', 2, 0.4], ['Joined', 2, 0.4]]);
  });

  it('begins again for someone who is put back to lead', async () => {
    const id = await g.insert('people', { first_name: 'Ida', last_name: 'Back', status: 'active', created_at: noon('01-02') });
    const since = async () => (await h.db.pool.query('select lead_since from people where id = $1', [id])).rows[0].lead_since as Date | null;
    expect(await since()).toBeNull();
    await h.db.pool.query("update people set status = 'lead' where id = $1", [id]);
    const first = await since();
    expect(Date.now() - first!.getTime()).toBeLessThan(60_000);
    await h.db.pool.query("update people set status = 'lead', lead_stage = 'contacted' where id = $1", [id]);
    expect(await since()).toEqual(first);
  });
});

it('takes the one in the middle', () => {
  expect([median([]), median([3]), median([10, 1, 2]), median([4, 1, 2, 10])]).toEqual([null, 3, 2, 3]);
});
