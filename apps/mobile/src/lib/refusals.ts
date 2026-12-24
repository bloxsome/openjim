import type { StaffCheckin } from './api';

type Problem = StaffCheckin['problems'][number];

export const problemWords: Record<Problem, string> = {
  not_booked: 'Not booked',
  waiver_required: 'Waiver not signed',
  no_membership: 'No membership',
  no_credits: 'No credits left',
  past_due: 'Payment past due',
};

/** Whether a refused check-in is one that staff may set aside with a reason, as opposed to a canceled class or a lost connection. */
export const canCheckInAnyway = (code: string): boolean => Object.hasOwn(problemWords, code);
/** The same for a refused booking. Someone who already has a place, or a canceled class, cannot be booked at all. */
export const canBookAnyway = (code: string): boolean => code === 'session_started' || (code !== 'not_booked' && canCheckInAnyway(code));

/** What to tell whoever stands at the desk after a check-in. */
export function checkinNews(firstName: string, what: string, { checkin, repeated }: { checkin: Pick<StaffCheckin, 'problems'>; repeated: boolean }): string {
  const done = `${firstName} ${repeated ? 'was already' : 'is'} checked in to ${what}.`;
  if (checkin.problems.length === 0) return done;
  return `${done} Worth a word: ${checkin.problems.map((p) => problemWords[p].toLowerCase()).join(', ')}.`;
}
