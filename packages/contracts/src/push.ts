import { z } from 'zod';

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
const target = { for: z.uuid(), org: z.uuid(), id: z.uuid().optional() };
export const PushLink = z
  .discriminatedUnion('as', [
    z.object({ ...target, as: z.literal('member'), to: z.enum(Object.keys(PUSH_SCREENS.member) as [keyof (typeof PUSH_SCREENS)['member']]), person: z.uuid().optional() }),
    z.object({ ...target, as: z.literal('staff'), to: z.enum(Object.keys(PUSH_SCREENS.staff) as [keyof (typeof PUSH_SCREENS)['staff']]) }),
  ])
  .refine((link) => (PUSH_SCREENS[link.as] as Record<string, { id: boolean }>)[link.to]!.id === (link.id !== undefined));
export type PushLink = z.infer<typeof PushLink>;
