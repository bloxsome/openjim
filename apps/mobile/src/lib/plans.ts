import type { BillingSettings, Plan, Subscription } from './api';

/** The plans a member may change a membership to. None while the gym has planned a change itself. */
export function changeablePlans(sub: Subscription, settings: BillingSettings, plans: Plan[]): Plan[] {
  if (settings.memberPlanChanges === 'off' || sub.kind !== 'recurring' || sub.cancelAtPeriodEnd || (sub.nextPlan && !sub.nextPlan.byMember)) return [];
  return plans.filter((p) => p.active && p.membersMayChoose && p.kind === 'recurring' && p.id !== sub.planId && p.currency === sub.currency);
}
