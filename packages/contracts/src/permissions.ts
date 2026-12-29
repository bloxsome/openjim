import { keysOf } from './keys.js';

/**
 * Permission catalogue. Roles are named sets of these strings and are fully
 * editable per organization. Add new permissions here as modules land.
 */
export const PERMISSIONS = {
  'org.update': 'Change organization name and settings',
  'location.manage': 'Create and edit locations',
  'role.manage': 'Create and edit roles and their permissions',
  'member.read': 'See who belongs to the organization',
  'member.manage': 'Add people to the organization and change their role',
  'payments.configure': 'Connect and configure payment providers',
  'people.read': 'See member and lead profiles',
  'people.manage': 'Create and edit member and lead profiles',
  'plan.manage': 'Create and edit membership plans and class packs',
  'billing.read': 'See memberships, invoices and payments',
  'billing.manage': 'Sell and cancel memberships, take payments, retry and refund',
  'schedule.manage': 'Create and edit classes and the schedule',
  'coach.manage': 'Edit coach profiles, qualifications and hours, and decide on time off',
  'payroll.read': 'See coaches’ pay rates, private notes and what their hours come to',
  'payroll.manage': 'Set pay rates, write private notes, correct hours and close pay periods',
  'attendance.manage': 'Book, cancel and check in other people',
  'appointment.manage': 'See every coach’s appointments, and book, move and cancel them',
  'checkin.manage': 'Set the check-in rules, pair kiosks and print check-in posters',
  'workout.manage': 'Plan and publish workouts, and edit movements, programs and training settings',
  'result.manage': 'Log and see workout results of other people, including private ones',
  'document.manage': 'Create and edit waivers and see signatures',
  'retail.sell': 'Sell products at the till, take returns and refund them',
  'retail.manage': 'Create and edit products, count and move stock, and connect card readers',
  'inbox.read': 'Read what members, leads and strangers write to the gym',
  'inbox.reply': 'Answer in the inbox, assign conversations and close them',
  'message.read': 'See messages sent to members and leads',
  'message.send': 'Send messages to members and leads',
  'message.manage': 'Connect email and SMS, edit templates and automations',
  'report.read': 'See reports on members, attendance, workouts, leads, appointments, messages and how much the shop sells',
  'report.money': 'See reports on revenue, recurring revenue and unpaid invoices, and what the shop earns and its stock is worth',
} as const;

export type Permission = keyof typeof PERMISSIONS;

export const ALL_PERMISSIONS: Permission[] = keysOf(PERMISSIONS);

export function isPermission(value: string): value is Permission {
  return Object.hasOwn(PERMISSIONS, value);
}

/** Roles created with every new organization. All but Owner can be edited or deleted. What coaches are paid is left to the owner to share. */
export const DEFAULT_ROLES: ReadonlyArray<{
  key: string;
  name: string;
  isOwner: boolean;
  permissions: Permission[];
}> = [
  { key: 'owner', name: 'Owner', isOwner: true, permissions: [] },
  {
    key: 'admin',
    name: 'Admin',
    isOwner: false,
    permissions: [
      'org.update',
      'location.manage',
      'role.manage',
      'member.read',
      'member.manage',
      'people.read',
      'people.manage',
      'plan.manage',
      'billing.read',
      'billing.manage',
      'schedule.manage',
      'coach.manage',
      'attendance.manage',
      'appointment.manage',
      'checkin.manage',
      'workout.manage',
      'result.manage',
      'document.manage',
      'retail.sell',
      'retail.manage',
      'inbox.read',
      'inbox.reply',
      'message.read',
      'message.send',
      'message.manage',
      'report.read',
      'report.money',
    ],
  },
  {
    key: 'coach',
    name: 'Coach',
    isOwner: false,
    permissions: ['member.read', 'people.read', 'attendance.manage', 'workout.manage', 'result.manage', 'report.read'],
  },
  {
    key: 'front_desk',
    name: 'Front desk',
    isOwner: false,
    permissions: ['member.read', 'people.read', 'people.manage', 'billing.read', 'billing.manage', 'attendance.manage', 'appointment.manage', 'inbox.read', 'inbox.reply', 'message.read', 'message.send', 'report.read', 'retail.sell'],
  },
];
