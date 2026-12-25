import { expect, it } from 'vitest';
import { ApiError, isOver, toApiError, unwrap } from './api';

const answer = (status: number, rest: { data?: unknown; error?: unknown }) => unwrap(Promise.resolve({ ...rest, response: new Response(null, { status }) }));

it('returns the body, and turns every kind of failure into words', async () => {
  expect(await answer(200, { data: { id: 1 } })).toEqual({ id: 1 });
  await expect(answer(409, { error: { error: { code: 'class_full', message: 'This class is full' } } })).rejects.toMatchObject({
    code: 'class_full',
    message: 'This class is full',
    status: 409,
  });
  // A proxy's error page, not our API.
  await expect(answer(502, { error: '<html>' })).rejects.toMatchObject({ code: 'http_error', message: 'The server answered with an error (502).' });
  await expect(unwrap(Promise.reject(new TypeError('Failed to fetch')))).rejects.toMatchObject({ code: 'network', status: 0 });
});

it('keeps an API error as it is and wraps anything else', () => {
  const err = new ApiError('forbidden', 'No', 403);
  expect(toApiError(err)).toBe(err);
  expect(toApiError(new Error('boom'))).toMatchObject({ code: 'unknown', message: 'boom' });
  expect(toApiError('boom')).toMatchObject({ message: 'Something went wrong' });
});

it('takes only a clear refusal for the end of a request that must not be done twice', () => {
  const over = (code: string, status: number) => isOver(new ApiError(code, 'No', status));
  expect([over('payment_failed', 402), over('conflict', 409)]).toEqual([true, true]);
  expect([over('network', 0), over('http_error', 502), over('already_sent', 409)]).toEqual([false, false, false]);
});
