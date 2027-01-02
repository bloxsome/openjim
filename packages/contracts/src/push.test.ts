import { expect, it } from 'vitest';
import { readPushLink } from './push.js';

const ID = '0b0e8a3e-6a53-4f5e-9f0e-0f6d3c0c7a11';
const base = { for: ID, org: ID };

it('reads links to screens of the app, with an id where one belongs', () => {
  for (const link of [{ as: 'member', to: 'bookings' }, { as: 'member', to: 'class', id: ID, person: ID }, { as: 'staff', to: 'classes' }]) {
    expect(readPushLink({ ...base, ...link })).toEqual({ ...base, ...link });
  }
});

it('takes nothing else', () => {
  for (const link of [
    { as: 'member', to: 'classes' },
    { as: 'staff', to: 'membership' },
    { as: 'owner', to: 'bookings' },
    { as: 'member', to: 'class' },
    { as: 'member', to: 'bookings', id: ID },
    { as: 'member', to: 'class', id: '../../staff' },
    { as: 'member', to: 'constructor' },
    { as: 'member', to: 'https://example.com' },
    { as: 'member', to: 'bookings', org: 'x' },
    { as: 'member', to: 'bookings', for: undefined },
    { as: 'member', to: 'bookings', person: 'x' },
    { as: 'member', to: 'bookings', org: [ID] },
  ]) {
    expect(readPushLink({ ...base, ...link }), JSON.stringify(link)).toBeUndefined();
  }
  for (const data of [undefined, null, 'x', []]) expect(readPushLink(data)).toBeUndefined();
});

it('leaves out what a link does not carry', () => {
  expect(readPushLink({ ...base, as: 'staff', to: 'today', person: ID, title: 'x' })).toEqual({ ...base, as: 'staff', to: 'today' });
});
