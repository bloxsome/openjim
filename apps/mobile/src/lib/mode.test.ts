import { expect, it } from 'vitest';
import type { Me } from './api';
import { openingMode, type Mode } from './mode';

const account = (member: boolean, staff: boolean) => ({ memberOf: member ? [{}] : [], memberships: staff ? [{}] : [] }) as unknown as Me;
const chosen: Array<Mode | null> = [null, 'member', 'staff'];

it('asks an account with both sides once, and then follows its choice', () => {
  expect(chosen.map((c) => openingMode(account(true, true), c))).toEqual(['choose', 'member', 'staff']);
});

it('leaves an account with one side no choice, whatever someone else chose on this device', () => {
  for (const c of chosen) {
    expect(openingMode(account(true, false), c)).toBe('member');
    expect(openingMode(account(false, true), c)).toBe('staff');
    expect(openingMode(account(false, false), c)).toBe('none');
  }
});
