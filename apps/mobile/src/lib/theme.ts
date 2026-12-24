import { tokens } from '@openjim/ui';
import Constants from 'expo-constants';

// Unset, the value does not reliably arrive as null (the web export's embedded config turns it into {}),
// so only a non-empty string counts as a brand color.
const configured: unknown = (Constants.expoConfig?.extra as { brandColor?: unknown } | undefined)?.brandColor;
const brand = typeof configured === 'string' && configured.trim() !== '' ? configured.trim() : null;

/** Shared design tokens, with the gym's brand color applied when the build sets one. */
export const theme = {
  ...tokens,
  color: { ...tokens.color, ...(brand ? { brand } : {}) },
};
