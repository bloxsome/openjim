import { afterEach, expect, it, vi } from 'vitest';
import { hostedFormUrl, setupReturnUrl } from './billing';

afterEach(() => vi.unstubAllGlobals());

it('opens a provider’s form over https only', () => {
  expect(hostedFormUrl('https://pay.example/form?x=1')?.href).toBe('https://pay.example/form?x=1');
  for (const url of [undefined, '', 'http://pay.example/', 'javascript:alert(1)', 'data:text/html,x', '//pay.example', '/form'])
    expect(hostedFormUrl(url)).toBeUndefined();
});

it('comes back to the same page without the result of an earlier visit', () => {
  vi.stubGlobal('window', { location: { href: 'https://gym.example/people/1?tab=billing&setup=done' } });
  expect(setupReturnUrl()).toBe('https://gym.example/people/1?tab=billing');
});
