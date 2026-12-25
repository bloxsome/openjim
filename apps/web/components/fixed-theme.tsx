import { tokens, type Palette } from '@openjim/ui';
import type { CSSProperties } from 'react';

const kebab = (s: string) => s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
const fixed = (palette: Palette, scheme: 'light' | 'dark') =>
  ({ ...Object.fromEntries(Object.entries(palette).map(([name, value]) => [`--oj-${kebab(name)}`, value])), colorScheme: scheme, background: palette.background, color: palette.text }) as CSSProperties;

/**
 * Styles that pin everything inside an element to one theme, whatever the
 * device or the person chose: a sheet of paper is light, a television across
 * the room is dark.
 */
export const LIGHT_THEME = fixed(tokens.color, 'light');
export const DARK_THEME = fixed(tokens.colorDark, 'dark');
