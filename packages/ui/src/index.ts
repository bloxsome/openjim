/**
 * Design tokens shared by the web and mobile apps. Web turns them into CSS
 * variables; React Native reads the values directly. A gym's branding
 * overrides `brand` at build or run time.
 */
export const tokens = {
  color: {
    brand: '#2563eb',
    brandText: '#ffffff',
    background: '#f8fafc',
    surface: '#ffffff',
    border: '#e2e8f0',
    text: '#0f172a',
    textMuted: '#64748b',
    danger: '#dc2626',
    success: '#16a34a',
  },
  radius: { sm: 6, md: 10, lg: 16 },
  space: { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 },
  font: { size: { sm: 13, md: 15, lg: 18, xl: 24, xxl: 32 } },
} as const;

export type Tokens = typeof tokens;
export type ColorToken = keyof Tokens['color'];

const kebab = (s: string) => s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

/** CSS custom properties for the color tokens, e.g. `--oj-brand-text: #ffffff;`. */
export function cssVariables(color: Record<string, string> = tokens.color): string {
  return Object.entries(color)
    .map(([name, value]) => `--oj-${kebab(name)}: ${value};`)
    .join(' ');
}
