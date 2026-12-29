import { colors } from '@openjim/ui';
import type { ConfigContext } from 'expo/config';
import { expect, it, vi } from 'vitest';
import appConfig from '../../app.config';
import { themeFor } from './theme';

vi.mock('expo-constants', () => ({ default: { expoConfig: { extra: { brandColor: '#ff0000' } } } }));
vi.mock('react-native', () => ({ StyleSheet: {}, useColorScheme: () => null }));

it('takes the gym’s brand color, then the build’s, in both schemes', () => {
  for (const scheme of ['light', 'dark'] as const) {
    expect(themeFor(scheme, '#d9f03a').color).toEqual(colors(scheme, '#d9f03a'));
    for (const unset of [undefined, null, '', 'blue']) expect(themeFor(scheme, unset).color).toEqual(colors(scheme, '#ff0000'));
  }
});

it('is the same object for the same input, so that styles are made once', () => {
  expect(themeFor('dark', '#ABC')).toBe(themeFor('dark', '#aabbcc'));
  expect(themeFor('dark')).not.toBe(themeFor('light'));
});

it('keeps a check-in code dark on white in both schemes', () => {
  for (const scheme of ['light', 'dark'] as const) expect(themeFor(scheme).scan).toEqual({ paper: '#ffffff', ink: '#000000' });
});

it('the app starts on the background its screens have', () => {
  const splash = appConfig({ config: {} } as ConfigContext).plugins!.find((p) => p[0] === 'expo-splash-screen');
  expect(splash![1]).toMatchObject({ backgroundColor: colors('light').background, dark: { backgroundColor: colors('dark').background } });
});
