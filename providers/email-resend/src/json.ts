const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

/** What arrived as an object, or an empty one for anything else. */
export const record = (value: unknown): Record<string, unknown> => (isRecord(value) ? value : {});
