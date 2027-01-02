/** What a notification on a phone can be about, each with a switch of its own per account and gym. */
export const PUSH_KINDS = {
  member: {
    reminders: { label: 'Reminders', description: 'The day before a class or appointment' },
    bookings: { label: 'Changes to bookings', description: 'A place from the waitlist, and classes or appointments that are booked for you, moved or canceled' },
    membership: { label: 'Membership', description: 'When something needs your attention, or the gym answers a request' },
    messages: { label: 'Messages', description: 'When the gym answers what you wrote' },
  },
  staff: {
    cover: { label: 'Cover', description: 'When you are asked to cover a class, and what came of your own requests' },
    coaching: { label: 'My classes and appointments', description: 'When someone else changes what you coach' },
    inbox: { label: 'Inbox', description: 'When somebody writes to the gym, if you may answer' },
  },
} as const;

export type MemberPushKind = keyof (typeof PUSH_KINDS)['member'];
export type StaffPushKind = keyof (typeof PUSH_KINDS)['staff'];
export type PushKind = MemberPushKind | StaffPushKind;

/** The screens of the app a notification can open. One with `id` is about the thing it names. */
export const PUSH_SCREENS = {
  member: { bookings: { id: false }, class: { id: true }, membership: { id: false }, document: { id: true }, messages: { id: false } },
  staff: { today: { id: false }, classes: { id: false }, class: { id: true }, conversation: { id: true } },
} as const;

export type PushScreen = { as: 'member'; to: keyof (typeof PUSH_SCREENS)['member'] } | { as: 'staff'; to: keyof (typeof PUSH_SCREENS)['staff'] };

/**
 * What a notification carries for the app, which has to take it for what anybody could have written. Only ids: it passes through
 * the services of Expo, Apple and Google. `for` is the account it was meant for, and `person` the child it is about.
 */
export type PushLink = { for: string; org: string; id?: string | undefined } & (
  | { as: 'member'; to: keyof (typeof PUSH_SCREENS)['member']; person?: string | undefined }
  | { as: 'staff'; to: keyof (typeof PUSH_SCREENS)['staff'] }
);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const isId = (value: unknown): value is string => typeof value === 'string' && UUID.test(value);
const isMaybeId = (value: unknown): value is string | undefined => value === undefined || isId(value);

/**
 * The link in `data`, or undefined if any part of it does not fit. Checked by hand, because this file is loaded by the apps:
 * Metro bundles a library whole, and Zod is a quarter of all the code of the mobile app.
 */
export function readPushLink(data: unknown): PushLink | undefined {
  if (typeof data !== 'object' || data === null) return undefined;
  const { for: account, org, as, to, id, person } = data as Record<string, unknown>;
  if (!isId(account) || !isId(org) || !isMaybeId(id) || typeof to !== 'string') return undefined;
  if (as !== 'member' && as !== 'staff') return undefined;
  const screens: Record<string, { id: boolean }> = PUSH_SCREENS[as];
  if (!Object.hasOwn(screens, to) || screens[to]!.id !== (id !== undefined)) return undefined;
  if (as === 'member' && !isMaybeId(person)) return undefined;
  return { for: account, org, as, to, ...(id ? { id } : {}), ...(as === 'member' && person ? { person } : {}) } as PushLink;
}
