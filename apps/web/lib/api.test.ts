import { afterEach, expect, it, vi } from 'vitest';
import { failure, newRequestId } from './api';

afterEach(() => vi.unstubAllGlobals());

it('makes valid, different request ids also without https, where randomUUID is missing', () => {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  expect(newRequestId()).toMatch(uuid);
  vi.stubGlobal('crypto', { getRandomValues: crypto.getRandomValues.bind(crypto) });
  const ids = Array.from({ length: 50 }, newRequestId);
  for (const id of ids) expect(id).toMatch(uuid);
  expect(new Set(ids).size).toBe(50);
});

it('passes on the server’s words for a failure, and has its own when there are none', () => {
  const refused = new Response(null, { status: 409 });
  expect(failure({ response: refused, error: { error: { code: 'conflict', message: 'This class is full' } } })).toBe('This class is full');
  expect(failure({ response: refused, error: '<html>' }, 'Could not book')).toBe('Could not book');
  expect(failure({ response: new Response(null, { status: 200 }) })).toBeUndefined();
});
