import { expect, it } from 'vitest';
import { endsAt, keptAt } from './deletion.js';

const gym = { orgId: '', orgName: 'Iron Works', isMember: true, isStaff: false, blockers: [] };
const none = { memberships: [], classes: 0, appointments: 0, paymentMethods: 0, toTeach: 0 };

it('says only what applies, in the singular and the plural', () => {
  expect(endsAt({ ...gym, ends: none, keeps: { invoices: 0, visits: 0, signatures: 0 } })).toEqual(['Your profile, messages and workout results are erased']);
  expect(keptAt({ ...gym, ends: none, keeps: { invoices: 0, visits: 0, signatures: 0 } })).toEqual([]);
  const much = { ...gym, isStaff: true, ends: { memberships: ['Unlimited', '10 classes'], classes: 1, appointments: 2, paymentMethods: 1, toTeach: 3 }, keeps: { invoices: 1, visits: 2, signatures: 1 } };
  expect(endsAt(much)).toEqual([
    'Your memberships end: Unlimited and 10 classes',
    '1 class you booked or wait for: canceled',
    '2 appointments: canceled',
    '1 saved payment method: removed',
    'Your profile, messages and workout results are erased',
    'You lose your access as staff',
    '3 classes and appointments you lead: still on the schedule, and someone else has to take over',
  ]);
  expect(keptAt(much)).toEqual([
    '1 invoice with the payments, without your name',
    '2 visits, without your name',
    '1 signed document, with your name',
    'If you coached: the classes you gave, and records of your pay with your name',
  ]);
});
