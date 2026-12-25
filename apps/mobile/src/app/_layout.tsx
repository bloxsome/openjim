import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SessionProvider } from '@/lib/session';
import { headerOptions, theme } from '@/lib/theme';

export { Failure as ErrorBoundary } from '@/components/Failure';

export default function RootLayout() {
  return (
    <SessionProvider>
      <StatusBar style={theme.scheme === 'dark' ? 'light' : 'dark'} />
      <Stack
        screenOptions={{
          ...headerOptions,
          contentStyle: { backgroundColor: theme.color.background },
        }}
      >
        <Stack.Screen name="index" options={{ headerShown: false }} />
        <Stack.Screen name="sign-in" options={{ title: 'Sign in', headerBackVisible: false, headerLeft: () => null }} />
        <Stack.Screen name="join" options={{ title: 'Join a gym' }} />
        <Stack.Screen name="(app)" options={{ headerShown: false }} />
        <Stack.Screen name="staff" options={{ headerShown: false }} />
      </Stack>
    </SessionProvider>
  );
}
