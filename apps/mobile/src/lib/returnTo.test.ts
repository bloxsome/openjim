import { expect, it } from 'vitest';
import { screenIn } from './returnTo';

it('returns to screens of the app only', () => {
  expect(screenIn('/check-in-code?code=AB12')).toBe('/check-in-code?code=AB12');
  for (const next of [undefined, '', 'schedule', '//evil.example', '/\\evil.example', 'https://evil.example', ['/schedule', '/membership']]) expect(screenIn(next)).toBeUndefined();
});
