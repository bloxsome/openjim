/** Why a membership is on hold, as members and staff choose it. */
export const HOLD_REASONS = {
  injury: 'Injury or illness',
  travel: 'Travel',
  family: 'Family',
  work: 'Work or study',
  money: 'Money',
  other: 'Something else',
} as const;

export type HoldReason = keyof typeof HOLD_REASONS;
export const HOLD_REASON_KEYS = Object.keys(HOLD_REASONS) as [HoldReason, ...HoldReason[]];
