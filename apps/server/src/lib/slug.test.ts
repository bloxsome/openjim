import { expect, it } from 'vitest';
import { newSlug } from './slug.js';

it.each([
  ['Iron Works', /^iron-works-[0-9a-f]{6}$/],
  ['  Café Émile & Søn!  ', /^cafe-emile-s-n-[0-9a-f]{6}$/],
  ['道場', /^gym-[0-9a-f]{6}$/],
  ['x'.repeat(100), /^x{40}-[0-9a-f]{6}$/],
])('makes a link out of the name %s', (name, slug) => {
  expect(newSlug(name)).toMatch(slug);
});
