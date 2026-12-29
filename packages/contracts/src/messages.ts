interface MergeFieldInfo {
  label: string;
  /** Stands in for the value in previews and test messages. */
  sample: string;
  /** What whoever writes the text should know. */
  hint?: string;
}

const FIELDS = {
  'person.firstName': { label: 'First name', sample: 'Mia' },
  'person.lastName': { label: 'Last name', sample: 'Member' },
  'person.fullName': { label: 'Full name', sample: 'Mia Member' },
  'gym.name': { label: 'Gym name', sample: 'Your gym' },
  'gym.url': {
    label: 'Link to the member page',
    sample: 'https://example.com/member',
    hint: 'The link to the member page only goes to people with an account. For everyone else its button, or the sentence that writes it out, is left out.',
  },
  'conversation.with': { label: 'Who wrote', sample: 'Mia Member' },
  'conversation.how': { label: 'How they wrote', sample: 'by text' },
  'link.url': { label: 'Link for this message', sample: 'https://example.com' },
  'link.expires': { label: 'How long the link works', sample: '14 days' },
  'invite.role': { label: 'Staff role', sample: 'Coach' },
  'invite.by': { label: 'Who invited them', sample: 'Olive Owner' },
  'invoice.description': { label: 'What was paid for', sample: 'Unlimited membership' },
  'invoice.amount': { label: 'Amount', sample: '$150.00' },
  'invoice.tax': { label: 'Tax in the amount', sample: 'Includes $12.00 Sales tax (8.6957%)' },
  'invoice.date': { label: 'Date', sample: 'March 3' },
  'invoice.nextStep': { label: 'What happens next', sample: 'We will try again on March 6.' },
  'refund.amount': { label: 'Refunded amount', sample: '$50.00' },
  'refund.tax': { label: 'Tax in the refund', sample: 'Includes $4.00 tax' },
  'sale.items': { label: 'What was bought', sample: '- 2 × Water: $5.00\n- T-shirt (M, black): $30.00' },
  'sale.refunded': { label: 'What was refunded', sample: 'Refunded: $5.00' },
  'plan.name': { label: 'Plan', sample: 'Unlimited' },
  'plan.from': { label: 'Plan before', sample: 'Basic' },
  'change.when': { label: 'When the plan changes', sample: 'when the membership renews on April 3' },
  'change.by': { label: 'Who made the change for them', sample: 'Pat Doe made this change.' },
  'plan.renewal': { label: 'When it renews', sample: 'It renews on April 3 for $150.00.' },
  'renewal.amount': { label: 'Renewal amount', sample: '$150.00' },
  'renewal.date': { label: 'Renewal date', sample: 'April 3' },
  'hold.dates': { label: 'When the hold is', sample: 'from March 3 until March 17' },
  'hold.terms': { label: 'Fee for the hold', sample: 'Nothing is charged while it lasts.' },
  'member.name': { label: 'Member', sample: 'Sam Doe' },
  'provider.name': { label: 'Payment provider', sample: 'Stripe' },
  'provider.record': { label: 'Customer at the payment provider', sample: 'cus_N1x2y3z4' },
  'class.name': { label: 'Class', sample: 'Strength' },
  'class.date': { label: 'Class date', sample: 'Tuesday, March 4' },
  'class.time': { label: 'Class time', sample: '6:00 PM' },
  'class.when': { label: 'When the class is', sample: 'Tuesday, March 4 at 6:00 PM' },
  'class.location': { label: 'Location', sample: 'Main floor' },
  'class.coach': { label: 'Coach', sample: 'With Alex Doe' },
  'cover.coach': { label: 'Coach who cannot come', sample: 'Alex Doe' },
  'cover.by': { label: 'Coach who takes over', sample: 'Robin Roe' },
  'timeOff.coach': { label: 'Coach', sample: 'Alex Doe' },
  'timeOff.dates': { label: 'Days off', sample: 'March 3 to March 7' },
  'timeOff.classes': { label: 'Classes affected', sample: 'They have 2 classes in that time.' },
  'timeOff.answer': { label: 'Answer', sample: 'approved' },
  'appointment.type': { label: 'Appointment', sample: 'Personal training' },
  'appointment.date': { label: 'Appointment date', sample: 'Tuesday, March 4' },
  'appointment.time': { label: 'Appointment time', sample: '6:00 PM' },
  'appointment.when': { label: 'When the appointment is', sample: 'Tuesday, March 4 at 6:00 PM' },
  'appointment.dates': { label: 'Dates of a repeating appointment', sample: '- Tuesday, March 4 at 6:00 PM\n- Tuesday, March 11 at 6:00 PM' },
  'appointment.before': { label: 'When it was before', sample: 'Monday, March 3 at 5:00 PM' },
  'appointment.location': { label: 'Location', sample: 'Main floor' },
  'appointment.coach': { label: 'Coach', sample: 'With Alex Doe' },
  'appointment.client': { label: 'Client', sample: 'Sam Doe' },
  'appointment.payment': { label: 'How it is paid', sample: 'Paid with your 10-session pack.' },
  'appointment.terms': { label: 'Rules for canceling', sample: 'You can move or cancel it at no cost up to 24 hours before.' },
  'document.title': { label: 'Document', sample: 'Liability waiver' },
  'lead.name': { label: 'Name', sample: 'Mia Member' },
  'lead.email': { label: 'Email', sample: 'mia@example.com' },
  'lead.phone': { label: 'Phone', sample: '(555) 010-0199' },
  'lead.message': { label: 'Their message', sample: 'Do you have classes for beginners?' },
  'lead.note': { label: 'Whether they are new', sample: 'This is a new lead.' },
  'summary.period': { label: 'Period', sample: 'Mar 1, 2027 to Mar 31, 2027' },
  'summary.previous': { label: 'Period before', sample: 'Feb 1, 2027 to Feb 28, 2027' },
  'summary.figures': { label: 'Figures', sample: 'Active members: 142 (before: 138)\nVisits: 1,204 (before: 1,150)' },
} satisfies Record<string, MergeFieldInfo>;

export type MergeField = keyof typeof FIELDS;

/** Everything a message template can fill in. */
export const MERGE_FIELDS: Readonly<Record<MergeField, MergeFieldInfo>> = FIELDS;
