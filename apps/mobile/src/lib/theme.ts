import { tokens, type Palette } from '@openjim/ui';
import Constants from 'expo-constants';
import { Appearance, type TextStyle } from 'react-native';

// Unset, the value does not reliably arrive as null (the web export's embedded config turns it into {}),
// so only a non-empty string counts as a brand color.
const configured: unknown = (Constants.expoConfig?.extra as { brandColor?: unknown } | undefined)?.brandColor;
const brand = typeof configured === 'string' && configured.trim() !== '' ? configured.trim() : null;

/**
 * Light or dark, as the device had it when the app started. Every style sheet is built once from these
 * colors, so a change of the device's setting shows the next time the app starts (the web build reloads itself).
 */
const scheme: 'light' | 'dark' = Appearance.getColorScheme() === 'dark' ? 'dark' : 'light';
const palette: Palette = scheme === 'dark' ? tokens.colorDark : tokens.color;

/**
 * The type scale. Headings are heavy and set tight, which is as close as the system font comes to the
 * narrow display face of the web console; figures that line up take `figures`.
 */
const type = {
  display: { fontSize: 28, lineHeight: 32, fontWeight: '800', letterSpacing: -0.7 },
  title: { fontSize: 22, lineHeight: 26, fontWeight: '800', letterSpacing: -0.5 },
  heading: { fontSize: 17, lineHeight: 22, fontWeight: '700', letterSpacing: -0.25 },
  body: { fontSize: 15, lineHeight: 21, fontWeight: '400' },
  strong: { fontSize: 15, lineHeight: 21, fontWeight: '600' },
  small: { fontSize: 13, lineHeight: 18, fontWeight: '400' },
  figures: { fontVariant: ['tabular-nums'] },
} satisfies Record<string, TextStyle>;

/** Shared design tokens, with the gym's brand color applied when the build sets one. */
export const theme = {
  ...tokens,
  scheme,
  color: { ...palette, ...(brand ? { brand } : {}) },
  type,
  /** A check-in code is black on white whatever the theme, for scanners. */
  scan: { paper: '#ffffff', ink: '#000000' },
  /** The smallest height of anything that is pressed. */
  touch: 48,
};

/** The look of the bar above every screen. */
export const headerOptions = {
  headerStyle: { backgroundColor: theme.color.surface },
  headerTintColor: theme.color.text,
  headerTitleStyle: { fontWeight: '800', fontSize: 19, letterSpacing: -0.4, color: theme.color.text },
  headerShadowVisible: false,
} as const;
