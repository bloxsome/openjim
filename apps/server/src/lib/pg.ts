import { conflict, thrownField } from './errors.js';

/** Drizzle wraps what the driver threw, so the database's own words may be one level down. */
const fieldOf = (err: unknown, key: string): unknown => thrownField(err, key) ?? thrownField(thrownField(err, 'cause'), key);
const codeOf = (err: unknown): unknown => fieldOf(err, 'code');

/** The database rejected a row because it duplicates a unique key. */
export const isUniqueViolation = (err: unknown): boolean => codeOf(err) === '23505';
/** The database rejected a row because it points at, or is pointed at by, another row. */
export const isForeignKeyViolation = (err: unknown): boolean => codeOf(err) === '23503';
/** The database rejected a row because it overlaps another one where only one may be. */
export const isExclusionViolation = (err: unknown): boolean => codeOf(err) === '23P01';
/** The database rejected a row about someone who has deleted their account (see 0047_deleted_people.sql). */
export const isDeletedPersonViolation = (err: unknown): boolean => codeOf(err) === 'OJ001';
/** The name of the constraint or unique index that turned a row down. */
export function violatedConstraint(err: unknown): string | undefined {
  const constraint = fieldOf(err, 'constraint');
  return typeof constraint === 'string' ? constraint : undefined;
}

/** Carry out a write that may be refused because something like it exists, and say that in these words. */
export async function uniquely<T>(taken: string, write: Promise<T>): Promise<T> {
  try {
    return await write;
  } catch (err) {
    throw isUniqueViolation(err) ? conflict(taken) : err;
  }
}
