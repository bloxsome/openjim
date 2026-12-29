/** What both apps say about a plan and its tax. */

interface Covers {
  classTypes?: Array<{ name: string }> | null;
  appointmentTypes?: Array<{ name: string }>;
}

/** What a credit of the plan is spent on, as one and as several: classes, sessions with a coach, or both. */
export const creditWords = ({ classTypes, appointmentTypes }: { classTypes?: unknown[] | null; appointmentTypes?: unknown[] }): readonly [one: string, many: string] =>
  !appointmentTypes?.length ? ['class', 'classes'] : classTypes?.length === 0 ? ['session', 'sessions'] : ['visit', 'visits'];

/** What a plan admits to, or undefined for one that admits to every class and open gym. */
export function planLimits({ classTypes, appointmentTypes = [], openGym }: Covers & { openGym: boolean }): string | undefined {
  const appointments = appointmentTypes.map((t) => t.name);
  if (!classTypes) {
    const all = ['All classes', ...appointments].join(', ');
    return openGym ? (appointments.length ? `${all} and open gym` : undefined) : `${all}, no open gym`;
  }
  return `Only ${[...classTypes.map((t) => t.name), ...appointments].join(', ')}${openGym ? ' and open gym' : ''}`;
}

/** "Sales tax (8.875%)" */
export const taxLabel = (tax: { name: string; percentage: number }): string => `${tax.name} (${tax.percentage}%)`;
