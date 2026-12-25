/** Color arithmetic for the tokens: WCAG contrast, and colors derived from a gym's brand color that stay readable. */

type Rgb = [number, number, number];

/** `#rgb` or `#rrggbb` as `#rrggbb` in lower case; anything else is not a color a gym can set. */
export function parseHex(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const match = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value.trim());
  if (!match) return null;
  const digits = match[1]!.toLowerCase();
  return `#${digits.length === 3 ? digits.replace(/./g, '$&$&') : digits}`;
}

const rgb = (hex: string): Rgb => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)) as Rgb;

/** Part of the way from one `#rrggbb` color to another: 0 gives `from`, 1 gives `to`. */
export function mix(from: string, to: string, amount: number): string {
  const [a, b] = [rgb(from), rgb(to)];
  return `#${a.map((channel, i) => Math.round(channel + (b[i]! - channel) * amount).toString(16).padStart(2, '0')).join('')}`;
}

function luminance(hex: string): number {
  const [r, g, b] = rgb(hex).map((channel) => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  }) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio of two `#rrggbb` colors, from 1 (the same) to 21 (black on white). */
export function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

/** Body text needs 4.5:1 (WCAG 2.2 AA). */
export const READABLE = 4.5;

/** Whichever of two text colors reads better on `background`. */
export const readableOn = (background: string, light: string, dark: string): string =>
  contrast(background, light) >= contrast(background, dark) ? light : dark;

/** `color`, moved toward `toward` only as far as it takes to read as text on every one of `backgrounds`. */
export function readableAs(color: string, backgrounds: string[], toward: string): string {
  const passes = (candidate: string) => backgrounds.every((background) => contrast(candidate, background) >= READABLE);
  for (let step = 0; step <= 50; step++) {
    const candidate = mix(color, toward, step / 50);
    if (passes(candidate)) return candidate;
  }
  return toward;
}
