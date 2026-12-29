import { colors } from '@openjim/ui';
import type { ConfigContext } from 'expo/config';
import { beforeEach, expect, it, vi } from 'vitest';
import appConfig from '../../app.config';

const extra = vi.hoisted((): { brandColor?: unknown } => ({}));
vi.mock('expo-constants', () => ({ default: { expoConfig: { extra } } }));
vi.mock('react-native', () => ({ StyleSheet: {}, useColorScheme: () => null }));

/** The app of a build with this as its color, which is read once at the start. */
async function build(brandColor: unknown) {
  extra.brandColor = brandColor;
  vi.resetModules();
  ({ themeFor } = await import('./theme'));
}
let themeFor: typeof import('./theme').themeFor;
beforeEach(() => build(null));

it('takes the build’s brand color, then the gym’s, then the default, in both schemes', async () => {
  for (const scheme of ['light', 'dark'] as const) {
    await build('#ff0000');
    for (const gym of ['#d9f03a', null]) expect(themeFor(scheme, gym).color).toEqual(colors(scheme, '#ff0000'));
    // The web build has {} where nothing was set.
    for (const unset of [null, {}, '', 'red']) {
      await build(unset);
      expect(themeFor(scheme, '#d9f03a').color).toEqual(colors(scheme, '#d9f03a'));
      for (const none of [undefined, null, '', 'blue']) expect(themeFor(scheme, none).color).toEqual(colors(scheme));
    }
  }
});

it('is the same object for the same input, so that styles are made once', () => {
  expect(themeFor('dark', '#ABC')).toBe(themeFor('dark', '#aabbcc'));
  expect(themeFor('dark')).not.toBe(themeFor('light'));
  expect(themeFor('dark', '#abc')).not.toBe(themeFor('dark'));
});

it('keeps a check-in code dark on white in both schemes', () => {
  for (const scheme of ['light', 'dark'] as const) expect(themeFor(scheme).scan).toEqual({ paper: '#ffffff', ink: '#000000' });
});

it('the app starts on the background its screens have', () => {
  const splash = appConfig({ config: {} } as ConfigContext).plugins!.find((p) => p[0] === 'expo-splash-screen');
  expect(splash![1]).toMatchObject({ backgroundColor: colors('light').background, dark: { backgroundColor: colors('dark').background } });
});
