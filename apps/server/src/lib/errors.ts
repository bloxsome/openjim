export class HttpError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
    /** What went wrong underneath, for the log. */
    cause?: unknown,
  ) {
    super(message, { cause });
    this.name = 'HttpError';
  }
}

/** A property of something that was thrown, which need not be an Error, or an object at all. */
export const thrownField = (thrown: unknown, key: string): unknown => (typeof thrown === 'object' && thrown !== null ? Reflect.get(thrown, key) : undefined);

export const unauthorized = (message = 'Sign in required') => new HttpError(401, 'unauthorized', message);
export const forbidden = (message = 'You do not have permission to do this') => new HttpError(403, 'forbidden', message);
export const notFound = (message = 'Not found') => new HttpError(404, 'not_found', message);
export const conflict = (message: string) => new HttpError(409, 'conflict', message);
export const personDeleted = () => new HttpError(409, 'person_deleted', 'This person has deleted their account, so nothing can be added to their profile any more');
/**
 * A request id that was used before, now with other content. The first try counts and this one does nothing. It has a
 * code of its own because an app must not answer it with a new id: the next press would then do the same thing twice.
 */
export const alreadySent = () => new HttpError(409, 'already_sent', 'We already received this, with different details. Check what was saved before you enter it again');
export const tooMany = () => new HttpError(429, 'rate_limited', 'Too many attempts. Try again shortly.');
export const badRequest = (message: string) => new HttpError(400, 'bad_request', message);
