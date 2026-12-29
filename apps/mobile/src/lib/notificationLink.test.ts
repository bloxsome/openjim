import { PUSH_SCREENS } from '@openjim/contracts/push';
import { expect, it } from 'vitest';
import { placeOf, readLink } from './notificationLink';

const ID = '0b0e8a3e-6a53-4f5e-9f0e-0f6d3c0c7a11';

it('has a place for everything a notification can open', () => {
  const places = Object.entries(PUSH_SCREENS).flatMap(([as, all]) =>
    Object.entries(all).map(([to, { id }]) => placeOf(readLink({ for: ID, org: ID, as, to, ...(id ? { id: ID } : {}) })!)),
  );
  expect(places).toEqual([
    { tab: '/schedule?view=bookings' },
    { tab: '/schedule?view=bookings', screen: `/class/${ID}` },
    { tab: '/membership' },
    { tab: '/profile', screen: `/document/${ID}` },
    { tab: '/profile', screen: '/messages' },
    { tab: '/staff' },
    { tab: '/staff/classes' },
    { tab: '/staff', screen: `/staff/class/${ID}` },
    { tab: '/staff', screen: `/staff/conversation/${ID}` },
  ]);
});

it('takes nothing from an address that does not fit', () => {
  for (const data of [undefined, null, 'x', {}, { for: ID, org: ID, as: 'member', to: 'class', id: '../staff' }, { for: ID, org: [ID, ID], as: 'member', to: 'bookings' }]) {
    expect(readLink(data)).toBeUndefined();
  }
});
