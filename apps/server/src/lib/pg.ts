import { conflict } from './errors.js';

const codeOf = (err: unknown): string | undefined =>
  (err as { code?: string })?.code ?? (err as { cause?: { code?: string } })?.cause?.code;

/** The database rejected a row because it duplicates a unique key. */
export const isUniqueViolation = (err: unknown): boolean => codeOf(err) === '23505';
/** The database rejected a row because it points at, or is pointed at by, another row. */
export const isForeignKeyViolation = (err: unknown): boolean => codeOf(err) === '23503';
/** The database rejected a row because it overlaps another one where only one may be. */
export const isExclusionViolation = (err: unknown): boolean => codeOf(err) === '23P01';
/** The name of the constraint or unique index that turned a row down. */
export const violatedConstraint = (err: unknown): string | undefined =>
  (err as { constraint?: string })?.constraint ?? (err as { cause?: { constraint?: string } })?.cause?.constraint;

/** Carry out a write that may be refused because something like it exists, and say that in these words. */
export async function uniquely<T>(taken: string, write: Promise<T>): Promise<T> {
  try {
    return await write;
  } catch (err) {
    throw isUniqueViolation(err) ? conflict(taken) : err;
  }
}
