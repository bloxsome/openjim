/**
 * Design tokens shared by the web and mobile apps. Web turns them into CSS
 * variables; React Native reads the values directly. A gym's branding
 * overrides `brand` at build or run time.
 *
 * The palette comes from the gym floor: chalk for the ground, rubber matting
 * for the navigation rail, and the cobalt and yellow of competition plates
 * for the brand and the accent.
 */
const light = {
  brand: '#2743d6',
  brandText: '#ffffff',
  accent: '#f2b705',
  accentText: '#231a00',
  background: '#f2f4f1',
  surface: '#ffffff',
  sunken: '#e8ebe7',
  border: '#dde2dc',
  borderStrong: '#bcc4bc',
  text: '#141a1c',
  textMuted: '#566165',
  danger: '#c0262d',
  success: '#17753f',
  warning: '#8a5200',
  rail: '#141c20',
  railText: '#e9eeeb',
  railMuted: '#9aa8a5',
} as const;

export type ColorToken = keyof typeof light;
export type Palette = Record<ColorToken, string>;

/** The same roles after dark: brand and state colors are lifted so text in them still passes 4.5:1 on the dark surface. */
const dark: Palette = {
  brand: '#8fa2ff',
  brandText: '#0a1030',
  accent: '#f2b705',
  accentText: '#231a00',
  background: '#0d1214',
  surface: '#161d20',
  sunken: '#090d0e',
  border: '#273236',
  borderStrong: '#3d4b50',
  text: '#e9eeeb',
  textMuted: '#9aa8a5',
  danger: '#ff8079',
  success: '#56c98f',
  warning: '#f0b54a',
  rail: '#090d0e',
  railText: '#e9eeeb',
  railMuted: '#8b9996',
};

export const tokens = {
  color: light,
  colorDark: dark,
  radius: { sm: 6, md: 10, lg: 16 },
  space: { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 },
  font: { size: { sm: 13, md: 15, lg: 18, xl: 24, xxl: 32 } },
} as const;

export type Tokens = typeof tokens;

const kebab = (s: string) => s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

/** CSS custom properties for the color tokens, e.g. `--oj-brand-text: #ffffff;`. */
export function cssVariables(color: Record<string, string> = tokens.color): string {
  return Object.entries(color)
    .map(([name, value]) => `--oj-${kebab(name)}: ${value};`)
    .join(' ');
}

/**
 * The whole theme as a style sheet: light by default, dark when the device
 * asks for it, and either one when `data-theme` on the root element says so.
 */
export function themeCss(): string {
  const [lightVars, darkVars] = [cssVariables(tokens.color), cssVariables(tokens.colorDark)];
  return [
    `:root { color-scheme: light; ${lightVars} }`,
    `@media (prefers-color-scheme: dark) { :root:not([data-theme='light']) { color-scheme: dark; ${darkVars} } }`,
    `:root[data-theme='dark'] { color-scheme: dark; ${darkVars} }`,
  ].join('\n');
}
