import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { setBackgroundColorAsync } from 'expo-system-ui';
import { useEffect, useMemo } from 'react';
import { NotificationsProvider } from '@/lib/notifications';
import { SessionProvider } from '@/lib/session';
import { useStackOptions, useTheme } from '@/lib/theme';

export { Failure as ErrorBoundary } from '@/components/Failure';

export default function RootLayout() {
  return (
    <SessionProvider>
      <NotificationsProvider>
        <Root />
      </NotificationsProvider>
    </SessionProvider>
  );
}

function Root() {
  const { scheme, color } = useTheme();
  const stackOptions = useStackOptions();
  // What the navigators draw by themselves, such as the back button and the space behind a screen that slides in.
  const navigation = useMemo(() => {
    const base = scheme === 'dark' ? DarkTheme : DefaultTheme;
    const { brandInk: primary, background, surface: card, text, border, danger: notification } = color;
    return { ...base, colors: { primary, background, card, text, border, notification } };
  }, [scheme, color]);
  // Behind everything: it shows while the phone turns or the keyboard moves, and past the ends of the web build's page.
  useEffect(() => {
    void Promise.resolve(setBackgroundColorAsync(color.background)).catch(() => {});
  }, [color.background]);

  return (
    <ThemeProvider value={navigation}>
      <StatusBar style="auto" />
      <Stack screenOptions={stackOptions}>
        <Stack.Screen name="index" options={{ headerShown: false }} />
        <Stack.Screen name="sign-in" options={{ title: 'Sign in', headerBackVisible: false, headerLeft: () => null }} />
        <Stack.Screen name="join" options={{ title: 'Join a gym' }} />
        <Stack.Screen name="open" options={{ headerShown: false }} />
        <Stack.Screen name="(app)" options={{ headerShown: false }} />
        <Stack.Screen name="staff" options={{ headerShown: false }} />
      </Stack>
    </ThemeProvider>
  );
}
