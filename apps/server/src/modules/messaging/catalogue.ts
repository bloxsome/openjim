import type { MergeField, PushKind, PushScreen } from '@openjim/contracts';
import { misplacedField } from './render.js';

/**
 * Messages OpenJim sends on its own. The texts here are defaults: a gym can
 * replace the wording or switch one off (except `locked` ones), which is
 * stored in message_templates under the same key.
 */
export interface SystemTemplate {
  key: string;
  name: string;
  /** Shown to staff: when this goes out. */
  description: string;
  channel: 'email' | 'sms' | 'push';
  category: 'transactional' | 'marketing';
  enabledByDefault: boolean;
  /** Cannot be switched off: people could not get in without it, or nobody else would tell the gym. */
  locked?: boolean;
  /** Carries a sign-in link, or figures not every role may see: the text is never shown to staff and is erased once sent. */
  sensitive?: boolean;
  /** Belongs to a person's account rather than a gym; gyms neither see nor edit it. */
  account?: boolean;
  /** Useless if it waits for morning, so quiet hours do not hold it. */
  urgent?: boolean;
  /** A notification: goes out along with this email, to the phones of whoever that is for. */
  beside?: { email: string; kind: PushKind; opens: PushScreen };
  /** A text: left out once this email and the notification beside it have both arrived. */
  sparedBy?: string;
  /** Merge fields available besides the common ones; see `fieldsOf`. */
  fields: MergeField[];
  subject?: string;
  body: string;
}

/** Available in every message a gym sends to a person. */
export const COMMON_FIELDS: MergeField[] = ['person.firstName', 'person.lastName', 'person.fullName', 'gym.name', 'gym.url'];

/**
 * What a gym can fill in. Others can read a locked phone, so notifications get no field with an amount, a full name, the
 * kind of an appointment, which can say something about someone's health, or a link.
 */
export const fieldsOf = (t: Pick<SystemTemplate, 'channel' | 'fields'>): MergeField[] => [...(t.channel === 'push' ? (['person.firstName', 'gym.name'] as const) : COMMON_FIELDS), ...t.fields];

// class.coach is a phrase, "With Alex Doe", and empty while nobody is assigned.
const CLASS_FIELDS: MergeField[] = ['class.name', 'class.date', 'class.time', 'class.location', 'class.coach'];
// class.when is a day and time, or for a recurring class its days.
const COACHING_FIELDS: MergeField[] = ['class.name', 'class.when', 'class.location', 'link.url'];
// appointment.coach is a phrase like class.coach. appointment.payment says what is still to be paid, and terms what canceling late costs.
const APPOINTMENT_FIELDS: MergeField[] = ['appointment.type', 'appointment.date', 'appointment.time', 'appointment.location', 'appointment.coach', 'link.url'];
// Of a repeating appointment, appointment.dates lists those a message is about.
const SERIES_FIELDS: MergeField[] = ['appointment.type', 'appointment.dates', 'appointment.location', 'appointment.coach', 'link.url'];
const CLIENT_SERIES_FIELDS: MergeField[] = ['appointment.type', 'appointment.dates', 'appointment.client', 'link.url'];
const CLIENT_FIELDS: MergeField[] = ['appointment.type', 'appointment.when', 'appointment.location', 'appointment.client', 'link.url'];
const INVOICE_FIELDS: MergeField[] = ['invoice.description', 'invoice.amount', 'invoice.tax', 'invoice.date'];

const PUSH_CLASS_FIELDS: MergeField[] = ['class.name', 'class.date', 'class.time', 'class.location'];
const PUSH_COACHING_FIELDS: MergeField[] = ['class.name', 'class.when', 'class.location'];
const PUSH_APPOINTMENT_FIELDS: MergeField[] = ['appointment.date', 'appointment.time', 'appointment.location'];
const PUSH_CLIENT_FIELDS: MergeField[] = ['appointment.when', 'appointment.location'];

/**
 * Meant for the recipient alone: a link can let whoever has it in, and not every role may see the figures. They stand on their own in
 * a text, never in a subject, which the message log shows, or in the address of another site.
 */
export const PRIVATE_FIELDS: MergeField[] = ['link.url', 'summary.figures'];

const TEMPLATES: SystemTemplate[] = [
  // Accounts
  {
    key: 'account.password_reset', name: 'Password reset', description: 'Someone asked to reset their password.',
    channel: 'email', category: 'transactional', enabledByDefault: true, locked: true, sensitive: true, account: true,
    fields: ['link.url', 'link.expires'],
    subject: 'Reset your password',
    body: 'Hi {{person.firstName}},\n\nUse this link to choose a new password. It works once and expires in {{link.expires}}.\n\n[Choose a new password]({{link.url}})\n\nIf you did not ask for this, you can ignore it. Your password stays the same.',
  },
  {
    key: 'account.verify_email', name: 'Confirm email address', description: 'A new account was created.',
    channel: 'email', category: 'transactional', enabledByDefault: true, locked: true, sensitive: true, account: true,
    fields: ['link.url'],
    subject: 'Confirm your email address',
    body: 'Hi {{person.firstName}},\n\nPlease confirm that this is your email address.\n\n[Confirm my email]({{link.url}})\n\nIf you did not create an account, you can ignore this.',
  },
  {
    key: 'account.deleted', name: 'Account deleted', description: 'Someone has deleted their account.',
    channel: 'email', category: 'transactional', enabledByDefault: true, locked: true, sensitive: true, account: true,
    fields: [],
    subject: 'Your account has been deleted',
    body: 'Hi {{person.firstName}},\n\nYour OpenJim account has been deleted. Your memberships have ended, your bookings are canceled, and your payment methods are no longer saved.\n\nYour gym keeps records of payments and visits without your name. Waivers you signed stay as you signed them.\n\nIf this was not you, please contact your gym.\n\nThis is the last email about this account. Your address is erased once it is on its way.',
  },
  // Invites
  {
    key: 'staff.invite', name: 'Staff invite', description: 'A new person is added to the staff.',
    channel: 'email', category: 'transactional', enabledByDefault: true, locked: true, sensitive: true,
    fields: ['link.url', 'link.expires', 'invite.role', 'invite.by'],
    subject: 'Join {{gym.name}} on OpenJim',
    body: 'Hi {{person.firstName}},\n\n{{invite.by}} has added you to the staff of {{gym.name}} as {{invite.role}}.\n\n[Accept the invite]({{link.url}})\n\nThe link works once and expires in {{link.expires}}.',
  },
  {
    key: 'person.invite', name: 'Member invite', description: 'Staff invite a member to create their account.',
    channel: 'email', category: 'transactional', enabledByDefault: true, locked: true, sensitive: true,
    fields: ['link.url', 'link.expires'],
    subject: 'Set up your {{gym.name}} account',
    body: 'Hi {{person.firstName}},\n\nCreate your account to book classes, sign your waiver and manage your membership at {{gym.name}}.\n\n[Create my account]({{link.url}})\n\nThe link works once and expires in {{link.expires}}.',
  },
  // Billing
  {
    key: 'billing.receipt', name: 'Receipt', description: 'A payment succeeds.',
    channel: 'email', category: 'transactional', enabledByDefault: true, fields: INVOICE_FIELDS,
    subject: 'Receipt from {{gym.name}}: {{invoice.amount}}',
    body: 'Hi {{person.firstName}},\n\nThank you. We received your payment.\n\n**{{invoice.description}}**\n{{invoice.amount}} on {{invoice.date}}\n\n{{invoice.tax}}\n\n[View my membership]({{gym.url}})',
  },
  {
    key: 'billing.refund', name: 'Refund', description: 'A payment is refunded.',
    channel: 'email', category: 'transactional', enabledByDefault: true, fields: [...INVOICE_FIELDS, 'refund.amount', 'refund.tax'],
    subject: 'Your refund from {{gym.name}}',
    body: 'Hi {{person.firstName}},\n\nWe refunded {{refund.amount}} for {{invoice.description}}. It can take a few days to appear on your statement.\n\n{{refund.tax}}',
  },
  {
    key: 'retail.receipt', name: 'Receipt from the till', description: 'Staff send the receipt of a sale to an address given at the till.',
    channel: 'email', category: 'transactional', enabledByDefault: true, fields: [...INVOICE_FIELDS, 'sale.items', 'sale.refunded'],
    subject: 'Receipt from {{gym.name}}: {{invoice.amount}}',
    body: 'Hi {{person.firstName}},\n\nThank you for your purchase on {{invoice.date}}.\n\n{{sale.items}}\n\n**Total {{invoice.amount}}**\n\n{{invoice.tax}}\n\n{{sale.refunded}}',
  },
  {
    key: 'billing.payment_failed', name: 'Payment failed', description: 'A payment for a membership, a fee or something bought on account does not go through. Once per attempt.',
    channel: 'email', category: 'transactional', enabledByDefault: true, fields: [...INVOICE_FIELDS, 'invoice.nextStep', 'link.url'],
    subject: 'Your {{gym.name}} payment did not go through',
    body: 'Hi {{person.firstName}},\n\nWe could not collect {{invoice.amount}} for {{invoice.description}}. {{invoice.nextStep}}\n\n[Open my account]({{link.url}})',
  },
  {
    key: 'billing.payment_failed_sms', name: 'Payment failed (text)', description: 'A payment for a membership, a fee or something bought on account does not go through. Once per attempt.',
    channel: 'sms', category: 'transactional', enabledByDefault: false, fields: [...INVOICE_FIELDS, 'link.url'],
    body: '{{gym.name}}: your payment of {{invoice.amount}} did not go through. Update your payment method: {{link.url}}',
  },
  {
    key: 'billing.renewal_reminder', name: 'Upcoming renewal', description: 'Three days before a membership renews.',
    channel: 'email', category: 'transactional', enabledByDefault: false, fields: ['plan.name', 'renewal.amount', 'renewal.date'],
    subject: 'Your {{gym.name}} membership renews on {{renewal.date}}',
    body: 'Hi {{person.firstName}},\n\nYour {{plan.name}} membership renews on {{renewal.date}} for {{renewal.amount}}. If your card has changed, please update it or tell us before then.\n\n[View my membership]({{gym.url}})',
  },
  {
    key: 'billing.plan_changed', name: 'Plan changed', description: 'A membership changes to another plan.',
    channel: 'email', category: 'transactional', enabledByDefault: true, fields: ['plan.name', 'plan.renewal', 'link.url'],
    subject: 'You are now on {{plan.name}}',
    body: 'Hi {{person.firstName}},\n\nYour membership at {{gym.name}} is now **{{plan.name}}**. {{plan.renewal}}\n\n[View my membership]({{link.url}})',
  },
  {
    key: 'billing.plan_change_planned', name: 'Change of plan planned', description: 'A member plans a change to another plan for the renewal.',
    channel: 'email', category: 'transactional', enabledByDefault: true, fields: ['plan.name', 'plan.from', 'plan.renewal', 'link.url'],
    subject: 'Your membership changes to {{plan.name}}',
    body: 'Hi {{person.firstName}},\n\nYour membership at {{gym.name}} changes from {{plan.from}} to **{{plan.name}}**. {{plan.renewal}} You can withdraw the change until then.\n\n[View my membership]({{link.url}})',
  },
  {
    key: 'billing.plan_change_called_off', name: 'Change of plan called off', description: 'Staff call off or replace a change of plan that a member had planned.',
    channel: 'email', category: 'transactional', enabledByDefault: true, fields: ['plan.name', 'plan.renewal', 'link.url'],
    subject: 'Your change to {{plan.name}} was called off',
    body: 'Hi {{person.firstName}},\n\nWe have called off the change of your membership at {{gym.name}} to **{{plan.name}}**. {{plan.renewal}} Please get in touch with us if you have questions.\n\n[View my membership]({{link.url}})',
  },
  {
    key: 'billing.plan_changed_by_member', name: 'Plan changed by a member', description: 'A member changes their own plan or plans to; goes to everyone who can manage memberships.',
    channel: 'email', category: 'transactional', enabledByDefault: true, fields: ['member.name', 'plan.name', 'plan.from', 'change.when', 'change.by', 'link.url'],
    subject: '{{member.name}} changes to {{plan.name}}',
    body: 'Hi {{person.firstName}},\n\n{{member.name}} changes from {{plan.from}} to **{{plan.name}}** {{change.when}}. {{change.by}}\n\n[Open their memberships]({{link.url}})',
  },
  {
    key: 'billing.membership_ended', name: 'Membership ended unpaid', description: 'A membership ends because the payment of someone else, who pays for it, keeps failing. Goes to the adult whose membership it was.',
    channel: 'email', category: 'transactional', enabledByDefault: true, fields: ['plan.name', 'link.url'],
    subject: 'Your {{plan.name}} membership has ended',
    body: 'Hi {{person.firstName}},\n\nYour **{{plan.name}}** membership at {{gym.name}} has ended because it was not paid for. Please get in touch with us if you would like to keep it.\n\n[View my membership]({{link.url}})',
  },
  {
    key: 'billing.card_left_at_provider', name: 'Payment method to remove by hand', description: 'Someone deletes their account while the payment provider refuses the gym’s keys, so their payment methods could not be removed there. Goes to everyone who can manage memberships.',
    channel: 'email', category: 'transactional', enabledByDefault: true, locked: true, fields: ['provider.name', 'provider.record'],
    subject: 'Remove a payment method at {{provider.name}}',
    body: 'Hi {{person.firstName}},\n\nSomeone has deleted their account at {{gym.name}}. Their payment methods are no longer saved here, but {{provider.name}} may still have them: it did not accept your keys, or is no longer connected.\n\nPlease sign in to {{provider.name}}, look for **{{provider.record}}** and remove what is saved there.',
  },
  {
    key: 'hold.confirmed', name: 'Membership on hold', description: 'A hold is agreed, or its end is moved.',
    channel: 'email', category: 'transactional', enabledByDefault: true, fields: ['plan.name', 'hold.dates', 'hold.terms', 'link.url'],
    subject: 'Your {{gym.name}} membership goes on hold',
    body: 'Hi {{person.firstName}},\n\nYour **{{plan.name}}** membership is on hold {{hold.dates}}. {{hold.terms}} The time you have already paid for is added when the hold ends.\n\n[View my membership]({{link.url}})',
  },
  {
    key: 'hold.declined', name: 'Hold declined', description: 'Staff decline a hold a member asked for.',
    channel: 'email', category: 'transactional', enabledByDefault: true, fields: ['plan.name', 'hold.dates'],
    subject: 'Your request to put your membership on hold',
    body: 'Hi {{person.firstName}},\n\nWe could not agree to put your **{{plan.name}}** membership on hold {{hold.dates}}, so it carries on as before. Please get in touch with us if you would like to talk about it.',
  },
  {
    key: 'hold.requested', name: 'Hold requested', description: 'A member asks to put their membership on hold; goes to everyone who can approve it.',
    channel: 'email', category: 'transactional', enabledByDefault: true, fields: ['member.name', 'plan.name', 'hold.dates', 'link.url'],
    subject: '{{member.name}} asks to put their membership on hold',
    body: 'Hi {{person.firstName}},\n\n{{member.name}} asks to put **{{plan.name}}** on hold {{hold.dates}}.\n\n[Review the request]({{link.url}})',
  },
  // Classes
  {
    key: 'booking.confirmed', name: 'Booking confirmed', description: 'Someone books a class.',
    channel: 'email', category: 'transactional', enabledByDefault: false, fields: CLASS_FIELDS,
    subject: 'You are booked: {{class.name}}, {{class.date}} at {{class.time}}',
    body: 'Hi {{person.firstName}},\n\nYou are booked for **{{class.name}}** on {{class.date}} at {{class.time}}, {{class.location}}.\n\n{{class.coach}}\n\nSee you there!',
  },
  {
    key: 'booking.reminder', name: 'Class reminder', description: 'A day before a class, to everyone who booked it earlier than that.',
    channel: 'email', category: 'transactional', enabledByDefault: false, fields: CLASS_FIELDS,
    subject: 'Reminder: {{class.name}}, {{class.date}} at {{class.time}}',
    body: 'Hi {{person.firstName}},\n\nYou are booked for **{{class.name}}** on {{class.date}} at {{class.time}}, {{class.location}}.\n\n{{class.coach}}\n\nCannot make it? Please cancel so someone else can have the place.\n\n[Manage my bookings]({{gym.url}})',
  },
  {
    key: 'booking.promoted', name: 'Off the waitlist', description: 'A place opens up and someone moves from the waitlist into the class.',
    channel: 'email', category: 'transactional', enabledByDefault: true, urgent: true, fields: CLASS_FIELDS,
    subject: 'You are in: {{class.name}}, {{class.date}} at {{class.time}}',
    body: 'Hi {{person.firstName}},\n\nA place opened up and you are now booked for **{{class.name}}** on {{class.date}} at {{class.time}}, {{class.location}}.\n\nCannot make it? Please cancel so someone else can have the place.\n\n[Manage my bookings]({{gym.url}})',
  },
  {
    key: 'booking.promoted_sms', name: 'Off the waitlist (text)', description: 'A place opens up and someone moves from the waitlist into the class.',
    channel: 'sms', category: 'transactional', enabledByDefault: false, urgent: true, sparedBy: 'booking.promoted', fields: CLASS_FIELDS,
    body: '{{gym.name}}: you are off the waitlist for {{class.name}}, {{class.date}} at {{class.time}}. If you cannot make it, cancel at {{gym.url}}',
  },
  {
    key: 'booking.class_canceled', name: 'Class canceled', description: 'The gym cancels a class someone had booked.',
    channel: 'email', category: 'transactional', enabledByDefault: true, urgent: true, fields: [...CLASS_FIELDS, 'link.url'],
    subject: 'Canceled: {{class.name}}, {{class.date}} at {{class.time}}',
    body: 'Hi {{person.firstName}},\n\n**{{class.name}}** on {{class.date}} at {{class.time}} has been canceled. We are sorry for the change of plans.\n\n[Book another class]({{link.url}})',
  },
  {
    key: 'booking.class_canceled_sms', name: 'Class canceled (text)', description: 'The gym cancels a class someone had booked.',
    channel: 'sms', category: 'transactional', enabledByDefault: false, urgent: true, sparedBy: 'booking.class_canceled', fields: [...CLASS_FIELDS, 'link.url'],
    body: '{{gym.name}}: {{class.name}} on {{class.date}} at {{class.time}} is canceled.\n\n[Book another class]({{link.url}})',
  },
  // Appointments
  {
    key: 'appointment.confirmed', name: 'Appointment confirmed', description: 'Someone books an appointment, or staff book one for them.',
    channel: 'email', category: 'transactional', enabledByDefault: true, fields: [...APPOINTMENT_FIELDS, 'appointment.payment', 'appointment.terms'],
    subject: 'You are booked: {{appointment.type}}, {{appointment.date}} at {{appointment.time}}',
    body: 'Hi {{person.firstName}},\n\nYou are booked for **{{appointment.type}}** on {{appointment.date}} at {{appointment.time}}, {{appointment.location}}.\n\n{{appointment.coach}}\n\n{{appointment.payment}}\n\n{{appointment.terms}}\n\n[See my booking]({{link.url}})',
  },
  {
    key: 'appointment.rescheduled', name: 'Appointment moved', description: 'An appointment gets another time, place or coach, whoever moved it.',
    channel: 'email', category: 'transactional', enabledByDefault: true, urgent: true, fields: APPOINTMENT_FIELDS,
    subject: 'Moved: {{appointment.type}} is now {{appointment.date}} at {{appointment.time}}',
    body: 'Hi {{person.firstName}},\n\nYour **{{appointment.type}}** appointment has moved. It is now on {{appointment.date}} at {{appointment.time}}, {{appointment.location}}.\n\n{{appointment.coach}}\n\n[See my booking]({{link.url}})',
  },
  {
    key: 'appointment.canceled', name: 'Appointment canceled', description: 'An appointment is canceled, by the person or by the gym.',
    channel: 'email', category: 'transactional', enabledByDefault: true, urgent: true, fields: [...APPOINTMENT_FIELDS, 'appointment.payment'],
    subject: 'Canceled: {{appointment.type}}, {{appointment.date}} at {{appointment.time}}',
    body: 'Hi {{person.firstName}},\n\nYour **{{appointment.type}}** appointment on {{appointment.date}} at {{appointment.time}} has been canceled.\n\n{{appointment.payment}}',
  },
  {
    key: 'appointment.reminder', name: 'Appointment reminder', description: 'A day before an appointment, to everyone who booked it earlier than that.',
    channel: 'email', category: 'transactional', enabledByDefault: true, fields: APPOINTMENT_FIELDS,
    subject: 'Reminder: {{appointment.type}}, {{appointment.date}} at {{appointment.time}}',
    body: 'Hi {{person.firstName}},\n\nYou are booked for **{{appointment.type}}** on {{appointment.date}} at {{appointment.time}}, {{appointment.location}}.\n\n{{appointment.coach}}\n\n[See my booking]({{link.url}})',
  },
  {
    key: 'appointment.reminder_sms', name: 'Appointment reminder (text)', description: 'A day before an appointment, to everyone who booked it earlier than that.',
    channel: 'sms', category: 'transactional', enabledByDefault: false, sparedBy: 'appointment.reminder', fields: APPOINTMENT_FIELDS,
    body: '{{gym.name}}: reminder of {{appointment.type}}, {{appointment.date}} at {{appointment.time}}, {{appointment.location}}. {{link.url}}',
  },
  {
    key: 'appointment.payment_failed', name: 'Appointment not booked', description: 'The payment for an appointment was still being confirmed and then failed.',
    channel: 'email', category: 'transactional', enabledByDefault: true, urgent: true, fields: APPOINTMENT_FIELDS,
    subject: 'Not booked: {{appointment.type}}, {{appointment.date}} at {{appointment.time}}',
    body: 'Hi {{person.firstName}},\n\nThe payment for **{{appointment.type}}** on {{appointment.date}} at {{appointment.time}} did not go through, so it is not booked and nothing was charged. The time may still be free.\n\n[Book again]({{link.url}})',
  },
  {
    key: 'appointment.series_booked', name: 'Repeating appointment booked', description: 'Staff book a repeating appointment for someone. One message for all of its dates.',
    channel: 'email', category: 'transactional', enabledByDefault: true, fields: [...SERIES_FIELDS, 'appointment.payment', 'appointment.terms'],
    subject: 'You are booked: {{appointment.type}}',
    body: 'Hi {{person.firstName}},\n\nYou are booked for **{{appointment.type}}** at {{appointment.location}}. These are the dates.\n\n{{appointment.dates}}\n\n{{appointment.coach}}\n\n{{appointment.payment}}\n\nFor each of them: {{appointment.terms}}\n\n[See my bookings]({{link.url}})',
  },
  {
    key: 'appointment.series_moved', name: 'Repeating appointment moved', description: 'Staff move several dates of a repeating appointment at once.',
    channel: 'email', category: 'transactional', enabledByDefault: true, urgent: true, fields: SERIES_FIELDS,
    subject: 'Moved: your {{appointment.type}} appointments',
    body: 'Hi {{person.firstName}},\n\nYour **{{appointment.type}}** appointments have moved. They are now at {{appointment.location}}, and these are the new times.\n\n{{appointment.dates}}\n\n{{appointment.coach}}\n\n[See my bookings]({{link.url}})',
  },
  {
    key: 'appointment.series_canceled', name: 'Repeating appointment canceled', description: 'Staff cancel several dates of a repeating appointment at once.',
    channel: 'email', category: 'transactional', enabledByDefault: true, urgent: true, fields: ['appointment.type', 'appointment.dates', 'appointment.payment', 'link.url'],
    subject: 'Canceled: your {{appointment.type}} appointments',
    body: 'Hi {{person.firstName}},\n\nThese **{{appointment.type}}** appointments have been canceled.\n\n{{appointment.dates}}\n\n{{appointment.payment}}\n\n[See my bookings]({{link.url}})',
  },
  {
    key: 'appointment.uncovered', name: 'Appointment not covered', description: 'A week before one date of a repeating appointment, when no membership or pack covers it.',
    channel: 'email', category: 'transactional', enabledByDefault: true, fields: [...APPOINTMENT_FIELDS, 'appointment.payment'],
    subject: 'Not covered yet: {{appointment.type}}, {{appointment.date}} at {{appointment.time}}',
    body: 'Hi {{person.firstName}},\n\nYou are booked for **{{appointment.type}}** on {{appointment.date}} at {{appointment.time}}, but no membership or pack of yours covers it.\n\n{{appointment.payment}}\n\nPlease renew or buy one before then, or cancel the appointment.\n\n[See my bookings]({{link.url}})',
  },
  // Coaches' appointments
  {
    key: 'coach.appointment_booked', name: 'Coach: new appointment', description: 'Someone books an appointment with a coach.',
    channel: 'email', category: 'transactional', enabledByDefault: true, fields: CLIENT_FIELDS,
    subject: 'New appointment: {{appointment.type}}, {{appointment.when}}',
    body: 'Hi {{person.firstName}},\n\n{{appointment.client}} is booked with you for **{{appointment.type}}**, {{appointment.when}}, {{appointment.location}}.\n\n[See my schedule]({{link.url}})',
  },
  {
    key: 'coach.appointment_moved', name: 'Coach: appointment moved', description: 'An appointment with a coach gets another time or place.',
    channel: 'email', category: 'transactional', enabledByDefault: true, urgent: true, fields: [...CLIENT_FIELDS, 'appointment.before'],
    subject: 'Moved: {{appointment.type}} is now {{appointment.when}}',
    body: 'Hi {{person.firstName}},\n\n**{{appointment.type}}** with {{appointment.client}} has moved from {{appointment.before}} to {{appointment.when}}, {{appointment.location}}.\n\n[See my schedule]({{link.url}})',
  },
  {
    key: 'coach.appointment_canceled', name: 'Coach: appointment canceled', description: 'Someone cancels an appointment with a coach, or it goes to another coach.',
    channel: 'email', category: 'transactional', enabledByDefault: true, urgent: true, fields: CLIENT_FIELDS,
    subject: 'Canceled: {{appointment.type}}, {{appointment.when}}',
    body: 'Hi {{person.firstName}},\n\n{{appointment.client}} is no longer booked with you for **{{appointment.type}}**, {{appointment.when}}.\n\n[See my schedule]({{link.url}})',
  },
  {
    key: 'coach.series_booked', name: 'Coach: new repeating appointment', description: 'Someone else on the staff books a repeating appointment with a coach, or moves one to them.',
    channel: 'email', category: 'transactional', enabledByDefault: true, fields: CLIENT_SERIES_FIELDS,
    subject: 'New appointments: {{appointment.type}} with {{appointment.client}}',
    body: 'Hi {{person.firstName}},\n\n{{appointment.client}} is booked with you for **{{appointment.type}}**. These are the dates.\n\n{{appointment.dates}}\n\n[See my schedule]({{link.url}})',
  },
  {
    key: 'coach.series_moved', name: 'Coach: repeating appointment moved', description: 'Several dates of a repeating appointment with a coach get another time or place at once.',
    channel: 'email', category: 'transactional', enabledByDefault: true, urgent: true, fields: CLIENT_SERIES_FIELDS,
    subject: 'Moved: {{appointment.type}} with {{appointment.client}}',
    body: 'Hi {{person.firstName}},\n\n**{{appointment.type}}** with {{appointment.client}} has moved. These are the new times.\n\n{{appointment.dates}}\n\n[See my schedule]({{link.url}})',
  },
  {
    key: 'coach.series_canceled', name: 'Coach: repeating appointment canceled', description: 'Several dates of a repeating appointment with a coach are canceled, or go to another coach, at once.',
    channel: 'email', category: 'transactional', enabledByDefault: true, urgent: true, fields: CLIENT_SERIES_FIELDS,
    subject: 'Canceled: {{appointment.type}} with {{appointment.client}}',
    body: 'Hi {{person.firstName}},\n\n{{appointment.client}} is no longer booked with you for **{{appointment.type}}** on these dates.\n\n{{appointment.dates}}\n\n[See my schedule]({{link.url}})',
  },
  // Coaches' classes
  {
    key: 'coach.assigned', name: 'Class assigned', description: 'A coach is put on a class or a recurring class by someone else.',
    channel: 'email', category: 'transactional', enabledByDefault: true, fields: COACHING_FIELDS,
    subject: 'You are coaching {{class.name}}',
    body: 'Hi {{person.firstName}},\n\nYou are now coaching **{{class.name}}**: {{class.when}}, {{class.location}}.\n\n[See my classes]({{link.url}})',
  },
  {
    key: 'coach.unassigned', name: 'Class reassigned', description: 'A coach is taken off a class or a recurring class by someone else.',
    channel: 'email', category: 'transactional', enabledByDefault: true, fields: COACHING_FIELDS,
    subject: 'You are no longer coaching {{class.name}}',
    body: 'Hi {{person.firstName}},\n\nYou are no longer coaching **{{class.name}}**: {{class.when}}, {{class.location}}.\n\n[See my classes]({{link.url}})',
  },
  {
    key: 'coach.class_canceled', name: 'Class canceled (coach)', description: 'A class is canceled; goes to its coaches.',
    channel: 'email', category: 'transactional', enabledByDefault: true, fields: COACHING_FIELDS,
    subject: 'Canceled: {{class.name}}',
    body: 'Hi {{person.firstName}},\n\n**{{class.name}}** has been canceled: {{class.when}}, {{class.location}}. You do not need to be there.\n\n[See my classes]({{link.url}})',
  },
  {
    key: 'cover.requested', name: 'Cover needed', description: 'A coach cannot make a class; goes to every colleague who is qualified and free.',
    channel: 'email', category: 'transactional', enabledByDefault: true, fields: [...COACHING_FIELDS, 'cover.coach'],
    subject: 'Can you cover {{class.name}}, {{class.when}}?',
    body: 'Hi {{person.firstName}},\n\n{{cover.coach}} cannot coach **{{class.name}}** on {{class.when}}, {{class.location}}. Can you take it? The first to accept gets the class.\n\n[Answer]({{link.url}})',
  },
  {
    key: 'cover.accepted', name: 'Cover found', description: 'A colleague takes over a class; goes to the coach who asked.',
    channel: 'email', category: 'transactional', enabledByDefault: true, fields: [...COACHING_FIELDS, 'cover.coach', 'cover.by'],
    subject: '{{cover.by}} is covering {{class.name}}',
    body: 'Hi {{person.firstName}},\n\n{{cover.by}} is taking **{{class.name}}** on {{class.when}}, {{class.location}}, in place of {{cover.coach}}. The schedule has been changed.\n\n[See the schedule]({{link.url}})',
  },
  {
    key: 'cover.unanswered', name: 'No cover found', description: 'Nobody has agreed to cover a class in time; goes to the coach and to everyone who manages the schedule.',
    channel: 'email', category: 'transactional', enabledByDefault: true, fields: [...COACHING_FIELDS, 'cover.coach'],
    subject: 'Still no cover for {{class.name}}, {{class.when}}',
    body: 'Hi {{person.firstName}},\n\nNobody has agreed to cover **{{class.name}}** on {{class.when}}, {{class.location}}, for {{cover.coach}}. Please assign someone or cancel the class.\n\n[Open the class]({{link.url}})',
  },
  {
    key: 'time_off.requested', name: 'Time off requested', description: 'A coach asks for time off; goes to everyone who can approve it.',
    channel: 'email', category: 'transactional', enabledByDefault: true, fields: ['timeOff.coach', 'timeOff.dates', 'timeOff.classes', 'link.url'],
    subject: '{{timeOff.coach}} asks for time off, {{timeOff.dates}}',
    body: 'Hi {{person.firstName}},\n\n{{timeOff.coach}} asks for time off, {{timeOff.dates}}. {{timeOff.classes}}\n\n[Review the request]({{link.url}})',
  },
  {
    key: 'time_off.decided', name: 'Time off answered', description: 'A manager approves or declines time off, or enters it for a coach.',
    channel: 'email', category: 'transactional', enabledByDefault: true, fields: ['timeOff.dates', 'timeOff.answer', 'link.url'],
    subject: 'Your time off, {{timeOff.dates}}: {{timeOff.answer}}',
    body: 'Hi {{person.firstName}},\n\nYour time off, {{timeOff.dates}}, has been {{timeOff.answer}}.\n\n[See the details]({{link.url}})',
  },
  // Leads
  {
    key: 'lead.enquiry_received', name: 'Enquiry received', description: 'Someone sends the enquiry form. Once a day at most.',
    channel: 'email', category: 'transactional', enabledByDefault: true, fields: [],
    subject: 'We received your message',
    body: 'Hi {{person.firstName}},\n\nThank you for getting in touch with {{gym.name}}. We have your message and will reply soon.\n\nIf you did not write to us, you can ignore this email.',
  },
  {
    key: 'lead.trial_invite', name: 'Free trial', description: 'A new lead sends the enquiry form while free trials are on, or staff send the link.',
    channel: 'email', category: 'transactional', enabledByDefault: true, locked: true, sensitive: true, fields: ['link.url', 'link.expires'],
    subject: 'Choose your free class at {{gym.name}}',
    body: 'Hi {{person.firstName}},\n\nThank you for your interest in {{gym.name}}. Your first visit is on us. Choose a class that suits you:\n\n[Choose a class]({{link.url}})\n\nThe link is only for you and works for {{link.expires}}. If you did not write to us, you can ignore this email.',
  },
  {
    key: 'lead.trial_booked', name: 'Free trial booked', description: 'A lead books a class with their free trial, or staff book it for them.',
    channel: 'email', category: 'transactional', enabledByDefault: true, sensitive: true, fields: [...CLASS_FIELDS, 'link.url'],
    subject: 'Your free class: {{class.name}}, {{class.date}} at {{class.time}}',
    body: 'Hi {{person.firstName}},\n\nYou are booked for **{{class.name}}** on {{class.date}} at {{class.time}}, {{class.location}}.\n\nPlease come ten minutes early so we can show you around.\n\n[See or cancel my booking]({{link.url}})',
  },
  {
    key: 'lead.trial_canceled', name: 'Free trial class canceled', description: 'The gym cancels a class a lead had booked with their free trial. Goes out instead of “Class canceled”.',
    channel: 'email', category: 'transactional', enabledByDefault: true, sensitive: true, urgent: true, fields: [...CLASS_FIELDS, 'link.url'],
    subject: 'Canceled: {{class.name}}, {{class.date}} at {{class.time}}',
    body: 'Hi {{person.firstName}},\n\n**{{class.name}}** on {{class.date}} at {{class.time}} has been canceled. We are sorry for the change of plans. Your free class is still yours: choose another one.\n\n[Choose another class]({{link.url}})',
  },
  {
    key: 'lead.staff_notice', name: 'New enquiry (to staff)', description: 'Someone sends the enquiry form. Goes to the staff chosen in the lead settings.',
    channel: 'email', category: 'transactional', enabledByDefault: true, fields: ['lead.name', 'lead.email', 'lead.phone', 'lead.message', 'lead.note', 'link.url'],
    subject: 'New enquiry from {{lead.name}}',
    body: '**{{lead.name}}** has sent the enquiry form. {{lead.note}}\n\nEmail: {{lead.email}}\n\nPhone: {{lead.phone}}\n\nMessage: {{lead.message}}\n\n[Open the profile]({{link.url}})',
  },
  // Inbox
  {
    key: 'inbox.staff_notice', name: 'New message (to staff)', description: 'Somebody writes to the gym. Goes to staff who asked for it in the inbox, once per conversation until it is read.',
    channel: 'email', category: 'transactional', enabledByDefault: true, fields: ['conversation.with', 'conversation.how', 'link.url'],
    subject: 'New message from {{conversation.with}}',
    body: '**{{conversation.with}}** has written to {{gym.name}} {{conversation.how}}.\n\n[Read and answer]({{link.url}})',
  },
  {
    key: 'inbox.answer', name: 'Answer in the app', description: 'Staff answer someone in the app. Goes out once until they have read it there.',
    channel: 'email', category: 'transactional', enabledByDefault: true, fields: ['link.url'],
    subject: '{{gym.name}} has answered you',
    body: 'Hi {{person.firstName}},\n\nThere is a new message for you from {{gym.name}}.\n\n[Read it]({{link.url}})',
  },
  // Waivers
  {
    key: 'document.to_sign', name: 'Waiver to sign', description: 'A required document is published or changed; goes to active members with an account and to the guardian of a child.',
    channel: 'email', category: 'transactional', enabledByDefault: true, fields: ['document.title', 'link.url'],
    subject: 'Please sign: {{document.title}}',
    body: 'Hi {{person.firstName}},\n\n{{gym.name}} needs your signature on **{{document.title}}** before your next class.\n\n[Read and sign]({{link.url}})',
  },
  // Reports
  {
    key: 'report.summary', name: 'Report summary', description: 'Weekly or monthly, to staff who asked for it on the Reports page.',
    channel: 'email', category: 'transactional', enabledByDefault: true, sensitive: true,
    fields: ['summary.period', 'summary.previous', 'summary.figures', 'link.url'],
    subject: '{{gym.name}}: your figures for {{summary.period}}',
    body: 'Hi {{person.firstName}},\n\nHere is how {{gym.name}} did from **{{summary.period}}**. In brackets, the figures for {{summary.previous}}.\n\n{{summary.figures}}\n\n[Open the reports]({{link.url}})\n\nThe reports say how each figure is worked out. You can change or stop this email there too.',
  },
  // Notifications in the app. Others can read them on a locked phone, so they say no more than what it is about and when.
  {
    key: 'booking.reminder_push', name: 'Class reminder (app)', description: 'A day before a class, to everyone who booked it earlier than that.',
    channel: 'push', category: 'transactional', enabledByDefault: true, beside: { email: 'booking.reminder', kind: 'reminders', opens: { as: 'member', to: 'class' } }, fields: PUSH_CLASS_FIELDS,
    subject: 'Reminder: {{class.name}}',
    body: '{{class.date}} at {{class.time}}, {{class.location}}. If you cannot make it, please cancel so someone else can have the place.',
  },
  {
    key: 'booking.promoted_push', name: 'Off the waitlist (app)', description: 'A place opens up and someone moves from the waitlist into the class.',
    channel: 'push', category: 'transactional', enabledByDefault: true, urgent: true, beside: { email: 'booking.promoted', kind: 'bookings', opens: { as: 'member', to: 'class' } }, fields: PUSH_CLASS_FIELDS,
    subject: 'You are in: {{class.name}}',
    body: 'A place opened up on {{class.date}} at {{class.time}}. If you cannot make it, please cancel so someone else can have it.',
  },
  {
    key: 'booking.class_canceled_push', name: 'Class canceled (app)', description: 'The gym cancels a class someone had booked.',
    channel: 'push', category: 'transactional', enabledByDefault: true, urgent: true, beside: { email: 'booking.class_canceled', kind: 'bookings', opens: { as: 'member', to: 'bookings' } }, fields: PUSH_CLASS_FIELDS,
    subject: 'Canceled: {{class.name}}',
    body: 'The class on {{class.date}} at {{class.time}} will not take place. We are sorry for the change of plans.',
  },
  {
    key: 'appointment.confirmed_push', name: 'Appointment confirmed (app)', description: 'Staff book an appointment for someone.',
    channel: 'push', category: 'transactional', enabledByDefault: true, beside: { email: 'appointment.confirmed', kind: 'bookings', opens: { as: 'member', to: 'bookings' } }, fields: PUSH_APPOINTMENT_FIELDS,
    subject: 'You have an appointment',
    body: '{{appointment.date}} at {{appointment.time}}, {{appointment.location}}.',
  },
  {
    key: 'appointment.rescheduled_push', name: 'Appointment moved (app)', description: 'Someone else moves an appointment.',
    channel: 'push', category: 'transactional', enabledByDefault: true, urgent: true, beside: { email: 'appointment.rescheduled', kind: 'bookings', opens: { as: 'member', to: 'bookings' } }, fields: PUSH_APPOINTMENT_FIELDS,
    subject: 'Your appointment has moved',
    body: 'It is now on {{appointment.date}} at {{appointment.time}}, {{appointment.location}}.',
  },
  {
    key: 'appointment.canceled_push', name: 'Appointment canceled (app)', description: 'Someone else cancels an appointment.',
    channel: 'push', category: 'transactional', enabledByDefault: true, urgent: true, beside: { email: 'appointment.canceled', kind: 'bookings', opens: { as: 'member', to: 'bookings' } }, fields: PUSH_APPOINTMENT_FIELDS,
    subject: 'Your appointment is canceled',
    body: 'It was on {{appointment.date}} at {{appointment.time}}.',
  },
  {
    key: 'appointment.reminder_push', name: 'Appointment reminder (app)', description: 'A day before an appointment, to everyone who booked it earlier than that.',
    channel: 'push', category: 'transactional', enabledByDefault: true, beside: { email: 'appointment.reminder', kind: 'reminders', opens: { as: 'member', to: 'bookings' } }, fields: PUSH_APPOINTMENT_FIELDS,
    subject: 'Reminder: your appointment',
    body: '{{appointment.date}} at {{appointment.time}}, {{appointment.location}}.',
  },
  {
    key: 'appointment.payment_failed_push', name: 'Appointment not booked (app)', description: 'The payment for an appointment was still being confirmed and then failed.',
    channel: 'push', category: 'transactional', enabledByDefault: true, urgent: true, beside: { email: 'appointment.payment_failed', kind: 'bookings', opens: { as: 'member', to: 'bookings' } }, fields: PUSH_APPOINTMENT_FIELDS,
    subject: 'Your appointment is not booked',
    body: '{{appointment.date}} at {{appointment.time}} did not work out. We have sent you an email about it.',
  },
  {
    key: 'appointment.series_booked_push', name: 'Repeating appointment booked (app)', description: 'Staff book a repeating appointment for someone. One notification for all of its dates.',
    channel: 'push', category: 'transactional', enabledByDefault: true, beside: { email: 'appointment.series_booked', kind: 'bookings', opens: { as: 'member', to: 'bookings' } }, fields: [],
    subject: 'You have new appointments',
    body: '{{gym.name}} has booked several dates for you. Open the app to see them.',
  },
  {
    key: 'appointment.series_moved_push', name: 'Repeating appointment moved (app)', description: 'Staff move several dates of a repeating appointment at once.',
    channel: 'push', category: 'transactional', enabledByDefault: true, urgent: true, beside: { email: 'appointment.series_moved', kind: 'bookings', opens: { as: 'member', to: 'bookings' } }, fields: [],
    subject: 'Your appointments have moved',
    body: '{{gym.name}} has changed several dates. Open the app to see the new times.',
  },
  {
    key: 'appointment.series_canceled_push', name: 'Repeating appointment canceled (app)', description: 'Staff cancel several dates of a repeating appointment at once.',
    channel: 'push', category: 'transactional', enabledByDefault: true, urgent: true, beside: { email: 'appointment.series_canceled', kind: 'bookings', opens: { as: 'member', to: 'bookings' } }, fields: [],
    subject: 'Appointments canceled',
    body: '{{gym.name}} has canceled several of your dates. Open the app to see which are left.',
  },
  {
    key: 'appointment.uncovered_push', name: 'Appointment not covered (app)', description: 'A week before one date of a repeating appointment, when no membership or pack covers it.',
    channel: 'push', category: 'transactional', enabledByDefault: true, beside: { email: 'appointment.uncovered', kind: 'bookings', opens: { as: 'member', to: 'bookings' } }, fields: PUSH_APPOINTMENT_FIELDS,
    subject: 'Your next appointment needs your attention',
    body: '{{appointment.date}} at {{appointment.time}}. Open the app to see what is missing.',
  },
  {
    key: 'billing.payment_failed_push', name: 'Payment failed (app)', description: 'A payment for a membership, a fee or something bought on account does not go through. It does not say so, because others can read a locked phone.',
    channel: 'push', category: 'transactional', enabledByDefault: true, beside: { email: 'billing.payment_failed', kind: 'membership', opens: { as: 'member', to: 'membership' } }, fields: [],
    subject: '{{gym.name}} needs you to check something',
    body: 'Open the app to see what to do.',
  },
  {
    key: 'billing.membership_ended_push', name: 'Membership ended unpaid (app)', description: 'A membership ends because the payment of someone else, who pays for it, keeps failing. It does not say so, because others can read a locked phone.',
    channel: 'push', category: 'transactional', enabledByDefault: true, beside: { email: 'billing.membership_ended', kind: 'membership', opens: { as: 'member', to: 'membership' } }, fields: [],
    subject: 'About your membership at {{gym.name}}',
    body: 'Something has changed. Open the app to see it.',
  },
  {
    key: 'hold.confirmed_push', name: 'Membership on hold (app)', description: 'A hold is agreed, or its end is moved.',
    channel: 'push', category: 'transactional', enabledByDefault: true, beside: { email: 'hold.confirmed', kind: 'membership', opens: { as: 'member', to: 'membership' } }, fields: [],
    subject: 'Your hold is confirmed',
    body: '{{gym.name}} has put it in. Open the app to see the dates.',
  },
  {
    key: 'hold.declined_push', name: 'Hold declined (app)', description: 'Staff decline a hold a member asked for.',
    channel: 'push', category: 'transactional', enabledByDefault: true, beside: { email: 'hold.declined', kind: 'membership', opens: { as: 'member', to: 'membership' } }, fields: [],
    subject: 'An answer to your request',
    body: '{{gym.name}} has written to you about the hold you asked for.',
  },
  {
    key: 'document.to_sign_push', name: 'Waiver to sign (app)', description: 'A required document is published or changed; goes to active members with an account and to the guardian of a child.',
    channel: 'push', category: 'transactional', enabledByDefault: true, beside: { email: 'document.to_sign', kind: 'membership', opens: { as: 'member', to: 'document' } }, fields: [],
    subject: 'Please sign before your next class',
    body: '{{gym.name}} has a document that needs your signature.',
  },
  {
    key: 'inbox.answer_push', name: 'Answer in the app (app)', description: 'Staff answer someone in the app. Goes out once until they have read it there.',
    channel: 'push', category: 'transactional', enabledByDefault: true, beside: { email: 'inbox.answer', kind: 'messages', opens: { as: 'member', to: 'messages' } }, fields: [],
    subject: '{{gym.name}} has answered you',
    body: 'Open the app to read it.',
  },
  {
    key: 'coach.appointment_booked_push', name: 'Coach: new appointment (app)', description: 'Someone books an appointment with a coach.',
    channel: 'push', category: 'transactional', enabledByDefault: true, beside: { email: 'coach.appointment_booked', kind: 'coaching', opens: { as: 'staff', to: 'today' } }, fields: PUSH_CLIENT_FIELDS,
    subject: 'New appointment',
    body: '{{appointment.when}}, {{appointment.location}}. {{gym.name}}',
  },
  {
    key: 'coach.appointment_moved_push', name: 'Coach: appointment moved (app)', description: 'An appointment with a coach gets another time or place.',
    channel: 'push', category: 'transactional', enabledByDefault: true, urgent: true, beside: { email: 'coach.appointment_moved', kind: 'coaching', opens: { as: 'staff', to: 'today' } }, fields: [...PUSH_CLIENT_FIELDS, 'appointment.before'],
    subject: 'Appointment moved',
    body: 'From {{appointment.before}} to {{appointment.when}}, {{appointment.location}}.',
  },
  {
    key: 'coach.appointment_canceled_push', name: 'Coach: appointment canceled (app)', description: 'Someone cancels an appointment with a coach, or it goes to another coach.',
    channel: 'push', category: 'transactional', enabledByDefault: true, urgent: true, beside: { email: 'coach.appointment_canceled', kind: 'coaching', opens: { as: 'staff', to: 'today' } }, fields: PUSH_CLIENT_FIELDS,
    subject: 'Appointment canceled',
    body: '{{appointment.when}}, {{appointment.location}}. {{gym.name}}',
  },
  {
    key: 'coach.series_booked_push', name: 'Coach: new repeating appointment (app)', description: 'Someone else on the staff books a repeating appointment with a coach, or moves one to them.',
    channel: 'push', category: 'transactional', enabledByDefault: true, beside: { email: 'coach.series_booked', kind: 'coaching', opens: { as: 'staff', to: 'today' } }, fields: [],
    subject: 'New repeating appointment',
    body: 'The dates are in your schedule at {{gym.name}}.',
  },
  {
    key: 'coach.series_moved_push', name: 'Coach: repeating appointment moved (app)', description: 'Several dates of a repeating appointment with a coach get another time or place at once.',
    channel: 'push', category: 'transactional', enabledByDefault: true, urgent: true, beside: { email: 'coach.series_moved', kind: 'coaching', opens: { as: 'staff', to: 'today' } }, fields: [],
    subject: 'Repeating appointment moved',
    body: 'The new times are in your schedule at {{gym.name}}.',
  },
  {
    key: 'coach.series_canceled_push', name: 'Coach: repeating appointment canceled (app)', description: 'Several dates of a repeating appointment with a coach are canceled, or go to another coach, at once.',
    channel: 'push', category: 'transactional', enabledByDefault: true, urgent: true, beside: { email: 'coach.series_canceled', kind: 'coaching', opens: { as: 'staff', to: 'today' } }, fields: [],
    subject: 'Repeating appointment canceled',
    body: 'Your schedule at {{gym.name}} shows what is left.',
  },
  {
    key: 'coach.assigned_push', name: 'Class assigned (app)', description: 'A coach is put on a class or a recurring class by someone else.',
    channel: 'push', category: 'transactional', enabledByDefault: true, beside: { email: 'coach.assigned', kind: 'coaching', opens: { as: 'staff', to: 'classes' } }, fields: PUSH_COACHING_FIELDS,
    subject: 'You are coaching {{class.name}}',
    body: '{{class.when}}, {{class.location}}.',
  },
  {
    key: 'coach.unassigned_push', name: 'Class reassigned (app)', description: 'A coach is taken off a class or a recurring class by someone else.',
    channel: 'push', category: 'transactional', enabledByDefault: true, beside: { email: 'coach.unassigned', kind: 'coaching', opens: { as: 'staff', to: 'classes' } }, fields: PUSH_COACHING_FIELDS,
    subject: 'You are no longer coaching {{class.name}}',
    body: '{{class.when}}, {{class.location}}.',
  },
  {
    key: 'coach.class_canceled_push', name: 'Class canceled (coach) (app)', description: 'A class is canceled; goes to its coaches.',
    channel: 'push', category: 'transactional', enabledByDefault: true, urgent: true, beside: { email: 'coach.class_canceled', kind: 'coaching', opens: { as: 'staff', to: 'classes' } }, fields: PUSH_COACHING_FIELDS,
    subject: 'Canceled: {{class.name}}',
    body: '{{class.when}}, {{class.location}}. You do not need to be there.',
  },
  {
    key: 'cover.requested_push', name: 'Cover needed (app)', description: 'A coach cannot make a class; goes to every colleague who is qualified and free.',
    channel: 'push', category: 'transactional', enabledByDefault: true, beside: { email: 'cover.requested', kind: 'cover', opens: { as: 'staff', to: 'classes' } }, fields: PUSH_COACHING_FIELDS,
    subject: 'Can you cover {{class.name}}?',
    body: '{{class.when}}, {{class.location}}. The first to accept gets the class.',
  },
  {
    key: 'cover.accepted_push', name: 'Cover found (app)', description: 'A colleague takes over a class; goes to the coach who asked.',
    channel: 'push', category: 'transactional', enabledByDefault: true, beside: { email: 'cover.accepted', kind: 'cover', opens: { as: 'staff', to: 'classes' } }, fields: PUSH_COACHING_FIELDS,
    subject: 'Cover found for {{class.name}}',
    body: '{{class.when}}, {{class.location}}. The schedule has been changed.',
  },
  {
    key: 'cover.unanswered_push', name: 'No cover found (app)', description: 'Nobody has agreed to cover a class in time; goes to the coach and to everyone who manages the schedule.',
    channel: 'push', category: 'transactional', enabledByDefault: true, beside: { email: 'cover.unanswered', kind: 'cover', opens: { as: 'staff', to: 'class' } }, fields: PUSH_COACHING_FIELDS,
    subject: 'Still no cover for {{class.name}}',
    body: '{{class.when}}, {{class.location}}. Please assign someone or cancel the class.',
  },
];

export const SYSTEM_TEMPLATES: ReadonlyMap<string, SystemTemplate> = new Map(TEMPLATES.map((t) => [t.key, t]));

/** The notification that goes out along with an email, by the email's key. */
export const NOTIFICATIONS: ReadonlyMap<string, SystemTemplate & Required<Pick<SystemTemplate, 'beside'>>> = new Map(
  TEMPLATES.flatMap((t) => (t.beside ? [[t.beside.email, { ...t, beside: t.beside }] as const] : [])),
);

/** The built-in messages a gym sees and can edit: all but those about a person's account. */
export const GYM_TEMPLATES: readonly SystemTemplate[] = [...SYSTEM_TEMPLATES.values()].filter((t) => !t.account);

/** Merge fields a gym's text may use: the common ones, and those of the built-in message it is the text of. */
export function fieldsFor(key: string | undefined, channel: SystemTemplate['channel']): MergeField[] {
  const builtIn = GYM_TEMPLATES.find((t) => t.key === key);
  // What may stand in an email may not all stand in a notification.
  return fieldsOf({ channel, fields: builtIn && (channel !== 'push' || builtIn.channel === 'push') ? builtIn.fields : [] });
}

/** A built-in message as a gym words it. A stored text that breaks the rule for private fields is not used. */
export function wordingOf(t: SystemTemplate, row: { subject: string | null; body: string } | undefined): { subject: string | null; body: string } {
  const own = { subject: row?.subject ?? t.subject ?? null, body: row?.body ?? t.body };
  return row && misplacedField(own.subject, own.body, PRIVATE_FIELDS) ? { subject: t.subject ?? null, body: t.body } : own;
}
