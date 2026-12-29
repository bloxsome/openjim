import type { z } from 'zod';
import type { DeletionAtGym } from './account.js';

/** What both apps say about deleting an account. */

type AtGym = z.infer<typeof DeletionAtGym>;

const list = (names: string[]) => new Intl.ListFormat('en', { type: 'conjunction' }).format(names);
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export const DELETION_FACTS = [
  'Your memberships end at once, and what you paid for them is not given back.',
  'Waivers you signed stay with the gym exactly as you signed them, with your name.',
  'This cannot be undone.',
];

/** What ends or goes at a gym, a line each. */
export function endsAt({ isMember, isStaff, ends }: AtGym): string[] {
  const { memberships, classes, appointments, paymentMethods, toTeach } = ends;
  return [
    memberships.length && `${memberships.length === 1 ? 'Your membership ends' : 'Your memberships end'}: ${list(memberships)}`,
    classes && `${count(classes, 'class', 'classes')} you booked or wait for: canceled`,
    appointments && `${count(appointments, 'appointment')}: canceled`,
    paymentMethods && `${count(paymentMethods, 'saved payment method')}: removed`,
    isMember && 'Your profile, messages and workout results are erased',
    isStaff && 'You lose your access as staff',
    toTeach && `${count(toTeach, 'class or appointment', 'classes and appointments')} you lead: still on the schedule, and someone else has to take over`,
  ].filter((line) => typeof line === 'string');
}

/** What the gym keeps, a line each. */
export function keptAt({ isStaff, keeps }: AtGym): string[] {
  const { invoices, visits, signatures } = keeps;
  return [
    invoices && `${count(invoices, 'invoice')} with the payments, without your name`,
    visits && `${count(visits, 'visit')}, without your name`,
    signatures && `${count(signatures, 'signed document')}, with your name`,
    isStaff && 'If you coached: the classes you gave, and records of your pay with your name',
  ].filter((line) => typeof line === 'string');
}
