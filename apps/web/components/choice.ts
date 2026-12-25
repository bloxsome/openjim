/**
 * The value when it is one of the allowed choices. A select or a form only hands over a string,
 * so this is where it becomes one of the values the options were written for.
 */
export function oneOf<const T extends string | number>(allowed: readonly T[], value: unknown): T | undefined {
  return allowed.find((choice) => choice === value);
}
