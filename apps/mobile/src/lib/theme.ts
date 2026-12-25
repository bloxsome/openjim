import { colors, tokens } from '@openjim/ui';
import Constants from 'expo-constants';
import type { TextStyle } from 'react-native';

// Unset, the value does not reliably arrive as null (the web export's embedded config turns it into {});
// `colors` takes only a hex color and otherwise keeps the default brand.
const brand: unknown = (Constants.expoConfig?.extra as { brandColor?: unknown } | undefined)?.brandColor;

const { size, lineHeight, weight } = tokens.font;

/** The shared type sizes by what they are for. Headings are bold and set a little tight; figures that line up take `figures`. */
const type = {
  display: { fontSize: size.xxl, lineHeight: lineHeight.xxl, fontWeight: weight.bold, letterSpacing: -0.6 },
  title: { fontSize: size.xl, lineHeight: lineHeight.xl, fontWeight: weight.bold, letterSpacing: -0.4 },
  heading: { fontSize: size.lg, lineHeight: lineHeight.lg, fontWeight: weight.bold, letterSpacing: -0.2 },
  body: { fontSize: size.md, lineHeight: lineHeight.md, fontWeight: weight.regular },
  strong: { fontSize: size.md, lineHeight: lineHeight.md, fontWeight: weight.semibold },
  small: { fontSize: size.sm, lineHeight: lineHeight.sm, fontWeight: weight.regular },
  figures: { fontVariant: ['tabular-nums'] },
} satisfies Record<string, TextStyle>;

/** Shared design tokens in the light scheme, with the gym's brand color applied when the build sets one. */
export const theme = {
  ...tokens,
  color: colors('light', brand),
  elevation: tokens.elevation.light,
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
  headerTitleStyle: { fontWeight: weight.bold, fontSize: size.lg, color: theme.color.text },
  headerShadowVisible: false,
} as const;
