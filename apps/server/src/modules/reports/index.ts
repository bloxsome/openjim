import type { ReportKey } from '@openjim/contracts';
import { appointmentsReport } from './appointments.js';
import { attendanceReport } from './attendance.js';
import { coachesReport } from './coaches.js';
import { leadsReport } from './leads.js';
import { membershipReport } from './membership.js';
import { messagesReport } from './messages.js';
import type { ReportDefinition } from './report.js';
import { revenueReport } from './revenue.js';
import { shopReport } from './shop.js';
import { workoutsReport } from './workouts.js';

export const reports: Record<ReportKey, ReportDefinition> = {
  revenue: revenueReport,
  membership: membershipReport,
  attendance: attendanceReport,
  workouts: workoutsReport,
  leads: leadsReport,
  shop: shopReport,
  appointments: appointmentsReport,
  coaches: coachesReport,
  messages: messagesReport,
};
