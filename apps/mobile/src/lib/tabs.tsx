import { StyleSheet, View, type ColorValue } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { TabIcon, type TabIconName } from '@/components/TabIcon';
import { headerOptions, theme } from './theme';

const { color } = theme;
/** From the top edge of the bar down to the icon. */
const MARKER_GAP = 9;

/** The icon of a tab; the one that is open gets a bar in the accent color above it, as on the web console's rail. */
export const tabIcon =
  (name: TabIconName) =>
  ({ color: tint, size, focused }: { color: ColorValue; size: number; focused: boolean }) => (
    <View style={styles.icon}>
      <View style={[styles.marker, focused && styles.markerOn]} />
      <TabIcon name={name} color={tint} size={size} />
    </View>
  );

/** How the tab bar looks in both the member and the staff area: the dark rail of the web console, laid flat. */
export function useTabOptions() {
  const insets = useSafeAreaInsets();
  return {
    ...headerOptions,
    tabBarActiveTintColor: color.railText,
    tabBarInactiveTintColor: color.railMuted,
    // A little taller than the default so label descenders are not clipped.
    tabBarStyle: { backgroundColor: color.rail, borderTopColor: color.rail, height: 64 + insets.bottom, paddingTop: 0 },
    tabBarLabelStyle: { fontSize: 11, lineHeight: 15, fontWeight: '600' as const, marginTop: 2 },
    sceneStyle: { backgroundColor: color.background },
  };
}

const styles = StyleSheet.create({
  icon: { alignItems: 'center', marginTop: 4 },
  // Hangs from the top edge of the bar, clear of the icon and its label.
  marker: { position: 'absolute', top: -MARKER_GAP, width: 32, height: 3, borderBottomLeftRadius: 2, borderBottomRightRadius: 2 },
  markerOn: { backgroundColor: color.accent },
});
