/**
 * Every figure in the reports, defined once. The server takes the label, unit
 * and definition of each tile and column from here, and with them the web app,
 * the CSV files and the summary email. The query for a figure must do what its
 * definition says; change the two together.
 */

export type ReportUnit = 'text' | 'date' | 'money' | 'count' | 'decimal' | 'percent';

/** Hours before a class from which canceling is late. */
export const LATE_CANCEL_HOURS = 12;

/** Someone who came at least `usualVisits` times in `usualDays` days, and in the `recentDays` after that at less than half that pace. */
export const AT_RISK = { recentDays: 21, usualDays: 56, usualVisits: 8 } as const;

/** What would last longer than `lastsDays` at the pace of the last `days` days, among products in stock since before those. */
export const SLOW_MOVER = { days: 90, lastsDays: 180 } as const;

interface MetricDefinition {
  label: string;
  unit: ReportUnit;
  definition: string;
  /** Which direction is good news; left out where neither is. */
  better?: 'up' | 'down';
}

const define = <K extends string>(metrics: Record<K, MetricDefinition>): Record<K, MetricDefinition> => metrics;

export const METRICS = define({
  // Money by payment date
  collected: {
    label: 'Collected',
    unit: 'money',
    better: 'up',
    definition: 'Payments that went through, on the day the money arrived: a bank debit counts when it settles. Includes sales tax and payments recorded by hand.',
  },
  refunded: {
    label: 'Refunded',
    unit: 'money',
    better: 'down',
    definition: 'Refunds, on the day they were made, even when the payment was in an earlier period. Refunds the payment provider rejected are left out.',
  },
  net_revenue: { label: 'Net revenue', unit: 'money', better: 'up', definition: 'Collected minus refunded, sales tax included.' },
  net_tax: { label: 'Sales tax', unit: 'money', definition: 'The sales tax in what was collected, minus the tax given back with refunds. It is part of net revenue.' },
  billed: {
    label: 'Billed',
    unit: 'money',
    better: 'up',
    definition: 'Invoices by the day they were made, paid or not, sales tax included. Canceled invoices are left out. Differs from collected, which goes by the day of payment.',
  },
  // Recurring revenue
  mrr: {
    label: 'Monthly recurring revenue',
    unit: 'money',
    better: 'up',
    definition:
      'What running memberships are worth per month, without sales tax. A yearly price counts for a twelfth, a weekly price 52/12 times. ' +
      'A membership with a late payment counts until it ends. One on hold counts for nothing until it runs again, whatever fee it is charged. Class packs and drop-ins do not count.',
  },
  mrr_new: { label: 'New', unit: 'money', definition: 'Monthly value of memberships of people who became members for the first time.' },
  mrr_returned: { label: 'Returned', unit: 'money', definition: 'Monthly value of memberships of people who came back after a time without one.' },
  mrr_expansion: { label: 'Expansion', unit: 'money', definition: 'Increases for people who stayed members: a dearer plan, a second membership, a higher price or a hold that ended.' },
  mrr_contraction: { label: 'Contraction', unit: 'money', definition: 'Decreases for people who stayed members: a cheaper plan, one membership fewer, a lower price or a hold that began.' },
  mrr_churned: { label: 'Churned', unit: 'money', definition: 'Monthly value lost with people who were left without a membership.' },
  // Late and unpaid
  failed_renewals: {
    label: 'Renewals that failed',
    unit: 'count',
    better: 'down',
    definition: 'Renewal invoices with a first failed charge in the period. A purchase that is declined on the spot sells nothing and is not counted.',
  },
  recovered: {
    label: 'Recovered',
    unit: 'percent',
    better: 'up',
    definition: 'Share of the renewals that failed in the period that have been paid by now, by a retry or by hand. Recent ones may still be paid.',
  },
  outstanding: { label: 'Unpaid invoices', unit: 'money', better: 'down', definition: 'Open invoices as of now, whatever period is chosen. Age counts from the day the invoice was made.' },
  // Membership
  active_members: {
    label: 'Active members',
    unit: 'count',
    better: 'up',
    definition:
      'People with a running recurring membership at the end of the day. Someone with two counts once, and someone with a late payment counts until the membership ends. ' +
      'Someone on hold is still a member and counts; one who has bought a membership that starts later does not yet. ' +
      'People with only a class pack or drop-in are not counted.',
  },
  on_hold: { label: 'On hold', unit: 'count', definition: 'Active members whose recurring memberships are all on hold at the end of the day.' },
  joined: { label: 'Joined', unit: 'count', better: 'up', definition: 'People whose first ever recurring membership began.' },
  returned: { label: 'Returned', unit: 'count', better: 'up', definition: 'Former members who began a membership again after at least a day without one.' },
  left: {
    label: 'Left',
    unit: 'count',
    better: 'down',
    definition: 'Members whose last running membership ended, on the day it ended. Changing plan without a day in between is not leaving, and neither is a cancellation that has not taken effect.',
  },
  churn: {
    label: 'Churn',
    unit: 'percent',
    better: 'down',
    definition: 'Of the people who were active members when the period began, the share who no longer are when it ends. Someone who left and came back within the period is not churn.',
  },
  retention: {
    label: 'Retention',
    unit: 'percent',
    better: 'up',
    definition: 'Of the people who first joined in a month, the share who are active members at the end of the first, second, third month after it. Someone who comes back counts again.',
  },
  tenure: {
    label: 'Average time as a member',
    unit: 'decimal',
    better: 'up',
    definition: 'Months of membership so far, averaged over the active members at the end of the period. Time without a membership does not count.',
  },
  at_risk: {
    label: 'At risk',
    unit: 'count',
    better: 'down',
    definition:
      `Active members who came at least ${AT_RISK.usualVisits} times in ${AT_RISK.usualDays / 7} weeks, and in the last ${AT_RISK.recentDays / 7} weeks at less than half that pace. ` +
      'Members who were on hold in those weeks are left out. As of now, whatever period is chosen.',
  },
  // Attendance
  visits: { label: 'Visits', unit: 'count', better: 'up', definition: 'Check-ins to classes, appointments and open gym, by everyone. Two classes on one day are two visits.' },
  visitors: { label: 'People who came', unit: 'count', better: 'up', definition: 'Different people with at least one visit.' },
  visits_per_visitor: { label: 'Visits per person', unit: 'decimal', better: 'up', definition: 'Visits divided by the people who came.' },
  classes_held: { label: 'Classes held', unit: 'count', definition: 'Classes that have ended. Canceled classes are left out.' },
  fill_rate: {
    label: 'Fill rate',
    unit: 'percent',
    better: 'up',
    definition: 'Booked spots divided by the spots there were, over the classes held. Walk-ins count as booked, and so do people who booked and did not come.',
  },
  attended: { label: 'Attended', unit: 'count', better: 'up', definition: 'Booked people who were checked in to the class.' },
  no_shows: {
    label: 'No-shows',
    unit: 'count',
    better: 'down',
    definition: 'Booked people who were not checked in. Classes where nobody at all was checked in are left out, because there the list was probably not taken.',
  },
  no_show_rate: { label: 'No-show rate', unit: 'percent', better: 'down', definition: 'No-shows divided by the bookings of the same classes.' },
  late_cancels: {
    label: 'Late cancellations',
    unit: 'count',
    better: 'down',
    definition: `Bookings canceled less than ${LATE_CANCEL_HOURS} hours before the class, by the member or by staff. Leaving the waitlist and classes the gym canceled do not count.`,
  },
  waitlisted: { label: 'Joined the waitlist', unit: 'count', definition: 'Times someone joined the waitlist of a class held in the period.' },
  waitlist_missed: { label: 'Got no spot', unit: 'count', better: 'down', definition: 'Of those, the times no spot came free for them, including people who left the waitlist.' },
  // Workouts
  workout_visits: { label: 'Visits on workout days', unit: 'count', definition: 'People checked in to a class on a day with a published workout that has a score. Once per person and day.' },
  workouts_logged: { label: 'Logged', unit: 'count', better: 'up', definition: 'Of those, the ones with a result logged for a workout of that day.' },
  logging_rate: { label: 'Logging rate', unit: 'percent', better: 'up', definition: 'Logged divided by visits on workout days.' },
  participation: { label: 'Participation', unit: 'percent', better: 'up', definition: 'Of the people who came to a class on a workout day, the share who logged at least one of those workouts.' },
  // Leads
  new_leads: {
    label: 'New leads',
    unit: 'count',
    better: 'up',
    definition: 'People added as a lead: by the enquiry form, by the sign-up page or by staff. Someone put back to lead counts on the day that last happened, not before.',
  },
  leads_won: {
    label: 'Leads who joined',
    unit: 'count',
    better: 'up',
    definition: 'Leads who bought their first membership, class pack or drop-in, or were made a member by staff, on that day, whenever they were added. A free trial is not joining.',
  },
  lead_conversion: {
    label: 'Conversion',
    unit: 'percent',
    better: 'up',
    definition: 'Of the leads added in the period, the share who have joined by now. Recent leads may still join, so the latest period looks lower than it will be.',
  },
  days_to_join: {
    label: 'Days to join',
    unit: 'decimal',
    better: 'down',
    definition: 'For the leads who joined in the period, the days since they were added as a lead. This is the one in the middle: half joined faster, half took longer.',
  },
  leads_contacted: { label: 'Contacted', unit: 'count', definition: 'Of the leads added in the period, those someone has called or written to by now, and those who got further than that.' },
  leads_trial: { label: 'Booked a trial', unit: 'count', definition: 'Of the leads added in the period, those who have booked a free trial by now, or whom staff moved to that stage.' },
  leads_joined: { label: 'Joined', unit: 'count', better: 'up', definition: 'Of the leads added in the period, those who have joined by now, with or without a trial first.' },
  leads_lost: { label: 'Lost', unit: 'count', better: 'down', definition: 'Of the leads added in the period, those marked as lost now.' },
  // The shop. Goes by the day at the location.
  units_sold: { label: 'Units sold', unit: 'count', better: 'up', definition: 'Products sold at the till, on the day of the sale, paid for yet or not. Sales that were called off are left out.' },
  units_returned: { label: 'Units returned', unit: 'count', better: 'down', definition: 'Products brought back, on the day they came back, also from earlier sales.' },
  shop_sold: { label: 'Sold', unit: 'money', better: 'up', definition: 'The price of the units sold, after discounts and without sales tax.' },
  shop_discount: { label: 'Discounts', unit: 'money', definition: 'What was taken off the listed prices of the units sold.' },
  shop_refunded: {
    label: 'Refunded',
    unit: 'money',
    better: 'down',
    definition: 'Refunds for products without sales tax, on the day they were made, also for earlier sales. A refund for a return counts for what was brought back, any other for the whole sale in proportion.',
  },
  shop_net: { label: 'Net sales', unit: 'money', better: 'up', definition: 'Sold minus refunded, without sales tax. Goes by the day of the sale, unlike revenue, which goes by the day of the payment and includes tax.' },
  shop_tax: { label: 'Sales tax', unit: 'money', definition: 'The sales tax on the units sold, minus the tax in the refunds. It is not part of net sales.' },
  shop_cost: {
    label: 'Cost of goods',
    unit: 'money',
    definition: 'The cost of the units sold, as it was at the sale, minus that of returned units that went back on the shelf. Returned goods that cannot be sold again stay a cost.',
  },
  margin: { label: 'Margin', unit: 'money', better: 'up', definition: 'Net sales minus the cost of goods, over the units that had a cost when they were sold.' },
  margin_rate: { label: 'Margin rate', unit: 'percent', better: 'up', definition: 'Margin divided by the net sales of the same units.' },
  units_without_cost: { label: 'Units without a cost', unit: 'count', better: 'down', definition: 'Units sold while no cost was set. They are part of net sales, but not of the margin.' },
  stock_cost: { label: 'Stock at cost', unit: 'money', definition: 'What is on hand now times today’s cost, whatever period is chosen. Products without a cost are left out, and stock below zero counts as none.' },
  stock_price: { label: 'Stock at list price', unit: 'money', definition: 'What is on hand now times today’s listed price, before discounts and before any tax that is added on top. Stock below zero counts as none.' },
  // Appointments
  appointments_booked: {
    label: 'Booked',
    unit: 'count',
    better: 'up',
    definition: 'Places booked in appointments that are over, by the day of the appointment. Places canceled in time are left out, and so are bookings whose first payment was declined.',
  },
  appointments_completed: { label: 'Completed', unit: 'count', better: 'up', definition: 'Of those, the ones where the client was checked in or marked as having come.' },
  appointments_late: { label: 'Canceled late', unit: 'count', better: 'down', definition: 'Of those, the ones canceled after the cutoff of the appointment type. Not counted when staff let it pass.' },
  appointments_missed: { label: 'No-shows', unit: 'count', better: 'down', definition: 'Of those, the ones marked as a no-show by staff.' },
  appointments_unmarked: { label: 'Not marked', unit: 'count', better: 'down', definition: 'Of those, the ones where nobody has said whether the client came.' },
  appointments_missed_rate: { label: 'No-show rate', unit: 'percent', better: 'down', definition: 'No-shows divided by completed and no-shows together.' },
  // Coaches
  coached_classes: { label: 'Classes', unit: 'count', definition: 'Classes that have ended, once for each coach who led or assisted.' },
  coached_appointments: { label: 'Appointments', unit: 'count', definition: 'Appointments that have ended and were not canceled, also when the client did not come.' },
  coach_hours: { label: 'Hours', unit: 'decimal', definition: 'The length of the classes and appointments that have ended, plus corrections. A correction counts on the last day of its pay period.' },
  coach_pay: {
    label: 'Pay',
    unit: 'money',
    definition: 'What those classes and appointments come to at the pay rates of their day, plus corrections. Closed pay periods count as they were closed. Work without a pay rate adds nothing.',
  },
  coached_unrated: { label: 'Without a pay rate', unit: 'count', better: 'down', definition: 'Classes and appointments for which the coach had no pay rate that day.' },
  coached_people: { label: 'People', unit: 'count', better: 'up', definition: 'Check-ins to those classes and appointments. With two coaches in a class, each has all of them.' },
  // Messages
  messages_sent: { label: 'Sent', unit: 'count', definition: 'Emails and texts handed to the email or text message service, by that day. Messages that were skipped or could not be sent are left out.' },
  messages_delivered: { label: 'Delivered', unit: 'count', better: 'up', definition: 'Of those, the ones reported as delivered by now, including ones marked as spam later. Not every service reports this.' },
  delivery_rate: { label: 'Delivery rate', unit: 'percent', better: 'up', definition: 'Delivered divided by sent. Empty when the service has reported nothing on them.' },
  messages_bounced: { label: 'Bounced', unit: 'count', better: 'down', definition: 'Of those, the ones reported as undeliverable by now.' },
  messages_complained: { label: 'Marked as spam', unit: 'count', better: 'down', definition: 'Of those, the ones a recipient has reported as spam by now.' },
  messages_unsubscribed: {
    label: 'Unsubscribed',
    unit: 'count',
    better: 'down',
    definition: 'Of those, the ones whose unsubscribe link has been used by now. Only marketing messages have one. Texts answered with STOP and choices made in the app are not counted.',
  },
});

export type MetricKey = keyof typeof METRICS;

/** The reports there are, in the order they are listed. */
export const REPORTS = {
  revenue: { title: 'Revenue', permission: 'report.money', byLocation: false },
  membership: { title: 'Members', permission: 'report.read', byLocation: false },
  attendance: { title: 'Attendance', permission: 'report.read', byLocation: true },
  workouts: { title: 'Workouts', permission: 'report.read', byLocation: false },
  leads: { title: 'Leads', permission: 'report.read', byLocation: false },
  shop: { title: 'Shop', permission: 'report.read', byLocation: true },
  appointments: { title: 'Appointments', permission: 'report.read', byLocation: true },
  coaches: { title: 'Coaches', permission: 'payroll.read', byLocation: false },
  messages: { title: 'Messages', permission: 'report.read', byLocation: false },
} as const;

export type ReportKey = keyof typeof REPORTS;
export const REPORT_KEYS = Object.keys(REPORTS) as [ReportKey, ...ReportKey[]];

export const REPORT_PERIODS = {
  last_7_days: 'Last 7 days',
  last_30_days: 'Last 30 days',
  last_90_days: 'Last 90 days',
  this_month: 'This month',
  last_month: 'Last month',
  this_year: 'This year',
  last_12_months: 'Last 12 months',
} as const;

export type ReportPeriod = keyof typeof REPORT_PERIODS;

/** Why a membership was canceled, as members and staff choose it. */
export const CANCEL_REASONS = {
  moving: 'Moving away',
  cost: 'Too expensive',
  time: 'Not enough time',
  health: 'Injury or health',
  other_gym: 'Going to another gym',
  plan_change: 'Changing to another plan',
  other: 'Something else',
} as const;

export type CancelReason = keyof typeof CANCEL_REASONS;
export const CANCEL_REASON_KEYS = Object.keys(CANCEL_REASONS) as [CancelReason, ...CancelReason[]];
