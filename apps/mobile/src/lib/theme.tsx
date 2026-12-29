import { colors, parseHex, tokens, type Scheme } from '@openjim/ui';
import Constants from 'expo-constants';
import { createContext, useContext, type ReactNode } from 'react';
import { StyleSheet, useColorScheme, type TextStyle } from 'react-native';

// Unset, the value does not reliably arrive as null (the web export's embedded config turns it into {});
// only a hex color counts.
const buildBrand: unknown = (Constants.expoConfig?.extra as { brandColor?: unknown } | undefined)?.brandColor;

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

const createTheme = (scheme: Scheme, brand: string | null) => ({
  ...tokens,
  scheme,
  color: colors(scheme, brand),
  elevation: tokens.elevation[scheme],
  type,
  /** A check-in code is black on white whatever the theme, for scanners. */
  scan: { paper: '#ffffff', ink: '#000000' },
  /** The smallest height of anything that is pressed. */
  touch: 48,
});

/** Shared design tokens in one scheme, with a brand color applied. */
export type Theme = ReturnType<typeof createTheme>;

const themes = new Map<string, Theme>();

/**
 * The theme of a scheme in the first of these that is a color: the build's, the gym's own, the default brand.
 * A build made for one gym looks like its icon and launch screen, whatever is set on the server.
 * The same input gives the same object, which is what styles are kept by.
 */
export function themeFor(scheme: Scheme, gymBrand?: unknown): Theme {
  const brand = parseHex(buildBrand) ?? parseHex(gymBrand);
  const key = `${scheme} ${brand}`;
  let theme = themes.get(key);
  if (!theme) themes.set(key, (theme = createTheme(scheme, brand)));
  return theme;
}

const BrandContext = createContext<unknown>(undefined);

/** Draws what is inside it in a gym's brand color, unless the build has its own. Each area of the app has one for the gym it shows. */
export function BrandProvider({ brand, children }: { brand: unknown; children: ReactNode }) {
  return <BrandContext.Provider value={brand}>{children}</BrandContext.Provider>;
}

/** The theme in the device's scheme, also while that changes. Works outside any provider, as the error screen needs. */
export function useTheme(): Theme {
  const brand = useContext(BrandContext);
  return themeFor(useColorScheme() === 'dark' ? 'dark' : 'light', brand);
}

type Styles = Parameters<typeof StyleSheet.create>[0];

/**
 * Styles made from the current theme, as a hook: `const useStyles = makeStyles(({ color }) => ({ … }))` beside a component and
 * `const styles = useStyles()` in it. They are made once per theme, not per component or render.
 */
export function makeStyles<S extends Styles>(make: (theme: Theme) => S & Styles): () => Readonly<S> {
  const made = new WeakMap<Theme, Readonly<S>>();
  return () => {
    const theme = useTheme();
    let styles = made.get(theme);
    if (!styles) made.set(theme, (styles = StyleSheet.create<S>(make(theme))));
    return styles;
  };
}

/** The look of a stack of screens and the bar above each. */
export function useStackOptions() {
  const { color } = useTheme();
  return {
    headerStyle: { backgroundColor: color.surface },
    headerTintColor: color.text,
    headerTitleStyle: { fontWeight: weight.bold, fontSize: size.lg, color: color.text },
    headerShadowVisible: false,
    contentStyle: { backgroundColor: color.background },
  } as const;
}
