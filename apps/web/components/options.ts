/** Whether `value`, such as what a select reports, is one of the options it was built from. */
export const isOneOf = <const T extends string>(options: readonly T[], value: string): value is T => options.some((option) => option === value);

/** Whether `key` is one of the keys `record` was written with. */
export const isKeyOf = <K extends string>(record: Readonly<Record<K, unknown>>, key: string): key is K => Object.hasOwn(record, key);
