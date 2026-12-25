import { describe, expect, it } from 'vitest';
import { colors, contrast, parseHex, READABLE, themeCss, type Colors, type Scheme } from './index.js';

const SCHEMES: Scheme[] = ['light', 'dark'];
/** Gym colors from the easy to the awkward: mid blue, near-white yellow, pure red, black, white, mid grey. */
const BRANDS = [undefined, '#2563eb', '#d9f03a', '#ff0000', '#000000', '#ffffff', '#808080', '#0f0'];

const surfaces = (c: Colors) => [c.background, c.surface, c.surfaceSunken];

describe.each(SCHEMES)('%s colors', (scheme) => {
  it.each(BRANDS)('text is readable everywhere it is drawn, with brand %s', (brand) => {
    const c = colors(scheme, brand);
    const pairs: Array<[string, string, string]> = [
      ...surfaces(c).flatMap((surface): Array<[string, string, string]> => [
        ['text', c.text, surface],
        ['textMuted', c.textMuted, surface],
        ['brandInk', c.brandInk, surface],
        ['danger', c.danger, surface],
        ['success', c.success, surface],
        ['warning', c.warning, surface],
        ['info', c.info, surface],
      ]),
      ['brandText on brand', c.brandText, c.brand],
      ['brandInk on brandSoft', c.brandInk, c.brandSoft],
      ['text on brandSoft', c.text, c.brandSoft],
      ['danger on dangerSoft', c.danger, c.dangerSoft],
      ['success on successSoft', c.success, c.successSoft],
      ['warning on warningSoft', c.warning, c.warningSoft],
      ['info on infoSoft', c.info, c.infoSoft],
      ['text on dangerSoft', c.text, c.dangerSoft],
      ['text on successSoft', c.text, c.successSoft],
      ['text on warningSoft', c.text, c.warningSoft],
      ['text on infoSoft', c.text, c.infoSoft],
    ];
    const unreadable = pairs.filter(([, ink, paper]) => contrast(ink, paper) < READABLE).map(([name, ink, paper]) => `${name}: ${ink} on ${paper}`);
    expect(unreadable).toEqual([]);
  });

  it('the edge of a control stands out from what is around it', () => {
    const c = colors(scheme);
    for (const surface of surfaces(c)) expect(contrast(c.borderStrong, surface)).toBeGreaterThanOrEqual(3);
  });
});

it('a readable brand color is used as it is', () => {
  expect(colors('light', '#1d4ed8').brandInk).toBe('#1d4ed8');
  expect(colors('light', '#1D4ED8').brand).toBe('#1d4ed8');
});

it('what is not a color leaves the default brand', () => {
  for (const value of [null, {}, '', 'blue', '#12', 'rgb(0,0,0)']) expect(colors('light', value)).toEqual(colors('light'));
  expect(parseHex(' #ABC ')).toBe('#aabbcc');
});

it('the stylesheet follows the device and lets an element fix its scheme', () => {
  const css = themeCss('#d9f03a');
  expect(css).toContain('--oj-brand: #d9f03a;');
  expect(css).toContain('--oj-brand-text: #18181b;');
  expect(css).toContain('--oj-radius-md: 8px;');
  expect(css).toContain('--oj-duration-base: 200ms;');
  expect(css).toMatch(/@media \(prefers-color-scheme: dark\) \{ :root \{ color-scheme: dark;/);
  expect(css).toContain("[data-theme='light'] { color-scheme: light;");
});
