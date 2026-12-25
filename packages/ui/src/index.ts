/**
 * Design tokens shared by the web and mobile apps. Web turns them into CSS
 * variables (`themeCss`); React Native reads the values directly (`colors`).
 * A gym's branding overrides `brand`; what is drawn with it is derived here so that it stays readable.
 */
import { contrast, mix, parseHex, READABLE, readableAs, readableOn } from './color.js';

export { contrast, mix, parseHex, READABLE } from './color.js';

export type Scheme = 'light' | 'dark';

/**
 * Colors by what they are for. A tone (`danger`, `success`, `warning`, `info`) reads as text on every surface and on its own
 * `…Soft` wash; `brand` is a fill that carries `brandText`, and `brandInk` is the brand as text, a link or a focus ring.
 */
const light = {
  background: '#f7f7f8',
  surface: '#ffffff',
  surfaceSunken: '#efeff1',
  border: '#e4e4e7',
  borderStrong: '#7e7e88',
  text: '#18181b',
  textMuted: '#5f5f6b',
  overlay: 'rgba(24, 24, 27, 0.5)',
  brand: '#2563eb',
  danger: '#b91c1c',
  dangerSoft: '#fdeaea',
  success: '#166534',
  successSoft: '#e6f5ea',
  warning: '#874a00',
  warningSoft: '#fdf0d5',
  info: '#1d4ed8',
  infoSoft: '#e8effe',
};

type Chosen = { [Name in keyof typeof light]: string };
/** The chosen colors and the ones worked out from the brand color. */
export type Colors = Chosen & { brandText: string; brandInk: string; brandSoft: string };
export type ColorToken = keyof Colors;

const dark: Chosen = {
  background: '#0e0e10',
  surface: '#18181b',
  surfaceSunken: '#09090b',
  border: '#2c2c31',
  borderStrong: '#6b6b75',
  text: '#f4f4f5',
  textMuted: '#a1a1aa',
  overlay: 'rgba(0, 0, 0, 0.65)',
  brand: '#2563eb',
  danger: '#ff9a9a',
  dangerSoft: '#331416',
  success: '#6ee7a0',
  successSoft: '#10291b',
  warning: '#fbbf4a',
  warningSoft: '#2e2108',
  info: '#93b4ff',
  infoSoft: '#131f3d',
};

const schemes: Record<Scheme, Chosen> = { light, dark };

/** White or near-black, whichever reads better on a fill; a mid grey takes pure black, the only text that reads on it. */
function onFill(fill: string): string {
  const best = readableOn(fill, light.surface, light.text);
  return contrast(fill, best) >= READABLE ? best : '#000000';
}

/** How much of the surface shows through a brand wash. */
const WASH: Record<Scheme, number> = { light: 0.9, dark: 0.82 };

/** The colors of a scheme, with a gym's brand color (`#rgb` or `#rrggbb`) applied when it is one. */
export function colors(scheme: Scheme = 'light', brand?: unknown): Colors {
  const base = schemes[scheme];
  const fill = parseHex(brand) ?? base.brand;
  const brandSoft = mix(fill, base.surface, WASH[scheme]);
  return {
    ...base,
    brand: fill,
    brandText: onFill(fill),
    brandInk: readableAs(fill, [base.surface, base.background, base.surfaceSunken, brandSoft], scheme === 'light' ? '#000000' : '#ffffff'),
    brandSoft,
  };
}

const shadows = (near: string, far: string) => ({
  sm: `0 1px 2px ${near}`,
  md: `0 1px 2px ${near}, 0 6px 16px ${near}`,
  lg: `0 2px 4px ${near}, 0 16px 40px ${far}`,
});

export const tokens = {
  color: colors('light'),
  radius: { sm: 6, md: 8, lg: 12, xl: 16, full: 9999 },
  space: { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 },
  font: {
    family: {
      sans: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
      mono: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
    },
    size: { xs: 12, sm: 14, md: 16, lg: 18, xl: 24, xxl: 32 },
    lineHeight: { xs: 16, sm: 20, md: 24, lg: 26, xl: 30, xxl: 38 },
    weight: { regular: '400', medium: '500', semibold: '600', bold: '700' },
  },
  /** Box shadows, as CSS and React Native both write them. Shadows are heavier on dark, where they are harder to see. */
  elevation: {
    light: shadows('rgba(24, 24, 27, 0.06)', 'rgba(24, 24, 27, 0.16)'),
    dark: shadows('rgba(0, 0, 0, 0.4)', 'rgba(0, 0, 0, 0.6)'),
  },
  motion: {
    /** Milliseconds. */
    duration: { fast: 120, base: 200, slow: 320 },
    easing: { standard: 'cubic-bezier(0.2, 0, 0, 1)', enter: 'cubic-bezier(0, 0, 0, 1)', exit: 'cubic-bezier(0.3, 0, 1, 1)' },
  },
} as const;

export type Tokens = typeof tokens;

const kebab = (s: string) => s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

const declarations = (prefix: string, values: Record<string, string | number>, unit = '') =>
  Object.entries(values)
    .map(([name, value]) => `--oj-${prefix}${kebab(name)}: ${value}${unit};`)
    .join(' ');

/** CSS custom properties for a set of colors, e.g. `--oj-brand-text: #ffffff;`. */
export const cssVariables = (color: Colors = tokens.color): string => declarations('', color);

const schemeCss = (scheme: Scheme, brand?: unknown) =>
  `color-scheme: ${scheme}; ${cssVariables(colors(scheme, brand))} ${declarations('shadow-', tokens.elevation[scheme])}`;

/**
 * The whole theme as a stylesheet. Pages follow the device's light or dark setting; `data-theme="light"` or
 * `data-theme="dark"` on an element fixes the scheme for what is inside it, e.g. a page made to be printed.
 */
export function themeCss(brand?: unknown): string {
  const { radius, font, motion } = tokens;
  const fixed = [
    declarations('radius-', radius, 'px'),
    declarations('font-', font.family),
    declarations('font-size-', font.size, 'px'),
    declarations('line-height-', font.lineHeight, 'px'),
    declarations('duration-', motion.duration, 'ms'),
    declarations('ease-', motion.easing),
  ].join(' ');
  const [lightCss, darkCss] = [schemeCss('light', brand), schemeCss('dark', brand)];
  return [
    `:root { ${fixed} ${lightCss} }`,
    `@media (prefers-color-scheme: dark) { :root { ${darkCss} } }`,
    `[data-theme='light'] { ${lightCss} }`,
    `[data-theme='dark'] { ${darkCss} }`,
  ].join('\n');
}
