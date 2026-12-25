/** `value` when it is one of `options`. What a select, a form or the address holds is only a string until it is checked. */
export const oneOf = <T extends string>(options: readonly T[], value: unknown): T | undefined => options.find((option) => option === value);

/** Whether `value` is a key of `labels`, the record a select's options are made from. */
export const isKeyOf = <T extends string>(labels: Record<T, unknown>, value: unknown): value is T => typeof value === 'string' && Object.hasOwn(labels, value);
