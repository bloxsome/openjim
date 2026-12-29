import { View, type ColorValue } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { TabIcon, type TabIconName } from '@/components/TabIcon';
import { makeStyles, useStackOptions, useTheme } from './theme';

/** From the top edge of the bar down to the icon. */
const MARKER_GAP = 9;

interface IconProps {
  color: ColorValue;
  size: number;
  focused: boolean;
}

/** The icon of a tab; the one that is open gets a bar in the brand color above it. */
export const tabIcon = (name: TabIconName) => (props: IconProps) => <MarkedIcon name={name} {...props} />;

function MarkedIcon({ name, color, size, focused }: IconProps & { name: TabIconName }) {
  const styles = useStyles();
  return (
    <View style={styles.icon}>
      <View style={[styles.marker, focused && styles.markerOn]} />
      <TabIcon name={name} color={color} size={size} />
    </View>
  );
}

/** How the tab bar looks in both the member and the staff area. */
export function useTabOptions() {
  const insets = useSafeAreaInsets();
  const { color } = useTheme();
  const { contentStyle, ...header } = useStackOptions();
  return {
    ...header,
    tabBarActiveTintColor: color.brandInk,
    tabBarInactiveTintColor: color.textMuted,
    // A little taller than the default so label descenders are not clipped.
    tabBarStyle: { backgroundColor: color.surface, borderTopColor: color.border, height: 64 + insets.bottom, paddingTop: 0 },
    tabBarLabelStyle: { fontSize: 11, lineHeight: 15, fontWeight: '600' as const, marginTop: 2 },
    sceneStyle: contentStyle,
  };
}

const useStyles = makeStyles(({ color }) => ({
  icon: { alignItems: 'center', marginTop: 4 },
  // Hangs from the top edge of the bar, clear of the icon and its label.
  marker: { position: 'absolute', top: -MARKER_GAP, width: 32, height: 3, borderBottomLeftRadius: 2, borderBottomRightRadius: 2 },
  markerOn: { backgroundColor: color.brandInk },
}));
