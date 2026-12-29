import { Tabs } from 'expo-router/js-tabs';
import { StyleSheet, View } from 'react-native';
import { ForWhom } from '@/components/ForWhom';
import { ModeButton } from '@/components/ModeSwitch';
import { useOpenOnTop } from '@/lib/onTop';
import { spoken } from '@/lib/spoken';
import { tabIcon, useTabOptions } from '@/lib/tabs';
import { useTheme } from '@/lib/theme';
import { useGymMessages } from '@/lib/useGymMessages';
import { useRepeat } from '@/lib/useRepeat';

/** Whom the screens are about, for those who act for children, and the way to staff mode, for those who work at a gym. */
const headerRight = () => (
  <View style={styles.right}>
    <ForWhom canSwitch />
    <ModeButton to="staff" />
  </View>
);

export default function TabsLayout() {
  const { color } = useTheme();
  const messages = useGymMessages();
  useRepeat(messages.reload, 60_000);
  useOpenOnTop();
  const answered = messages.data?.unread ?? false;
  return (
    <Tabs screenOptions={{ ...useTabOptions(), headerRight }}>
      <Tabs.Screen name="schedule" options={{ title: 'Schedule', tabBarIcon: tabIcon('schedule') }} />
      <Tabs.Screen name="workouts" options={{ title: 'Workouts', tabBarIcon: tabIcon('workouts') }} />
      <Tabs.Screen name="check-in" options={{ title: 'Check in', tabBarIcon: tabIcon('check-in') }} />
      <Tabs.Screen name="membership" options={{ title: 'Membership', tabBarIcon: tabIcon('membership') }} />
      <Tabs.Screen
        name="profile"
        options={{
          title: 'Profile',
          tabBarIcon: tabIcon('profile'),
          // A dot without words, so it is said in the tab's name.
          tabBarBadge: answered ? '' : undefined,
          tabBarBadgeStyle: [styles.dot, { backgroundColor: color.brandInk }],
          tabBarAccessibilityLabel: answered ? spoken('Profile', 'new answer from the gym') : undefined,
        }}
      />
    </Tabs>
  );
}

const styles = StyleSheet.create({
  right: { flexDirection: 'row', alignItems: 'center' },
  // Clear of the bar over the open tab.
  dot: { top: 2, minWidth: 10, height: 10, borderRadius: 5 },
});
