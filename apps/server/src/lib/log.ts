import { DrizzleQueryError } from 'drizzle-orm/errors';
import type { FastifyRequest } from 'fastify';

/**
 * How errors are written to the log. A failed query carries its parameters in
 * its message, and PostgreSQL names the offending values in `detail`: password
 * hashes, email addresses, message texts. Only the statement and the names of
 * what it ran into are kept.
 */
export function serializeError(err: unknown, depth = 0): { type: string; message: string; stack: string; [key: string]: unknown } {
  if (!(err instanceof Error)) return { type: typeof err, message: String(err), stack: '' };
  const message = err instanceof DrizzleQueryError ? `Failed query: ${err.query}` : err.message;
  const { code, statusCode, constraint, table, column } = err as unknown as Record<string, unknown>;
  const frames = err.stack?.indexOf('\n    at ') ?? -1;
  const nested = depth < 5;
  return {
    type: err.name,
    message,
    // The stack starts with the original message.
    stack: `${err.name}: ${message}${frames >= 0 ? err.stack!.slice(frames) : ''}`,
    ...Object.fromEntries(Object.entries({ code, statusCode, constraint, table, column }).filter(([, v]) => v !== undefined)),
    ...(nested && err.cause ? { cause: serializeError(err.cause, depth + 1) } : {}),
    ...(nested && err instanceof AggregateError ? { errors: err.errors.map((e) => serializeError(e, depth + 1)) } : {}),
  };
}

/** How requests are written to the log: without the query, in which staff search for names, emails and phone numbers. */
export const serializeRequest = (req: Pick<FastifyRequest, 'method' | 'url' | 'ip'>) => ({ method: req.method, url: req.url.split('?')[0], remoteAddress: req.ip });
