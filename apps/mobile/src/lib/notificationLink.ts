import { PushLink } from '@openjim/contracts/push';
import type { Href } from 'expo-router';

/** The link in a notification, or in an address of `/open`. Anyone can write either, so nothing is taken over that does not fit. */
export function readLink(data: unknown): PushLink | undefined {
  return PushLink.safeParse(data).data;
}

/** The address that checks a link and then opens its screen. It goes through sign-in like any other. */
export const openHref = (link: PushLink) => ({ pathname: '/open', params: link }) satisfies Href;

/** The view of the schedule tab with what someone has booked. */
const BOOKINGS = '/schedule?view=bookings';

/** The tab a checked link leads to, and the screen on top of it if it is about one thing. */
export function placeOf(link: PushLink): { tab: Href; screen?: Href } {
  if (link.as === 'staff') {
    switch (link.to) {
      case 'today':
        return { tab: '/staff' };
      case 'classes':
        return { tab: '/staff/classes' };
      case 'class':
        return { tab: '/staff', screen: `/staff/class/${link.id!}` };
      case 'conversation':
        return { tab: '/staff', screen: `/staff/conversation/${link.id!}` };
    }
  }
  switch (link.to) {
    case 'bookings':
      return { tab: BOOKINGS };
    case 'membership':
      return { tab: '/membership' };
    case 'class':
      return { tab: BOOKINGS, screen: `/class/${link.id!}` };
    case 'document':
      return { tab: '/profile', screen: `/document/${link.id!}` };
    case 'messages':
      return { tab: '/profile', screen: '/messages' };
  }
}
