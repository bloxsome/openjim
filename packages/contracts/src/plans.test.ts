import { expect, it } from 'vitest';
import { creditWords, planLimits, taxLabel } from './plans.js';

const some = [{ name: 'Yoga' }];

it('says what a plan is for', () => {
  const said = (classTypes: Array<{ name: string }> | null, appointmentTypes: Array<{ name: string }>, openGym: boolean) => [
    creditWords({ classTypes, appointmentTypes })[1],
    planLimits({ classTypes, appointmentTypes, openGym }),
  ];
  expect(said(null, [], true)).toEqual(['classes', undefined]);
  expect(said(null, [], false)).toEqual(['classes', 'All classes, no open gym']);
  expect(said(null, [{ name: 'Coaching' }], true)).toEqual(['visits', 'All classes, Coaching and open gym']);
  expect(said(some, [], true)).toEqual(['classes', 'Only Yoga and open gym']);
  expect(said([], [{ name: 'Coaching' }], false)).toEqual(['sessions', 'Only Coaching']);
});

it('names a tax with its rate', () => {
  expect(taxLabel({ name: 'Sales tax', percentage: 8.875 })).toBe('Sales tax (8.875%)');
});
