import type { ColorValue } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { TabIcon, type TabIconName } from '@/components/TabIcon';
import { theme } from './theme';

export const tabIcon =
  (name: TabIconName) =>
  ({ color, size }: { color: ColorValue; size: number }) => <TabIcon name={name} color={color} size={size} />;

/** How the tab bar looks in both the member and the staff area. */
export function useTabOptions() {
  const insets = useSafeAreaInsets();
  return {
    headerStyle: { backgroundColor: theme.color.surface },
    headerTintColor: theme.color.text,
    tabBarActiveTintColor: theme.color.brandInk,
    tabBarInactiveTintColor: theme.color.textMuted,
    // A little taller than the default so label descenders are not clipped.
    tabBarStyle: { backgroundColor: theme.color.surface, borderTopColor: theme.color.border, height: 58 + insets.bottom, paddingTop: 4 },
    tabBarLabelStyle: { fontSize: 11, lineHeight: 15 },
    sceneStyle: { backgroundColor: theme.color.background },
  };
}
