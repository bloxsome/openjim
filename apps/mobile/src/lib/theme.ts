import { colors, tokens } from '@openjim/ui';
import Constants from 'expo-constants';

// Unset, the value does not reliably arrive as null (the web export's embedded config turns it into {});
// `colors` takes only a hex color and otherwise keeps the default brand.
const brand: unknown = (Constants.expoConfig?.extra as { brandColor?: unknown } | undefined)?.brandColor;

/** Shared design tokens in the light scheme, with the gym's brand color applied when the build sets one. */
export const theme = {
  ...tokens,
  color: colors('light', brand),
  elevation: tokens.elevation.light,
};
