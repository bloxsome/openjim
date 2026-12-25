import { Tabs } from 'expo-router/js-tabs';
import { StyleSheet, View } from 'react-native';
import { ForWhom } from '@/components/ForWhom';
import { ModeButton } from '@/components/ModeSwitch';
import { tabIcon, useTabOptions } from '@/lib/tabs';

/** Whom the screens are about, for those who act for children, and the way to staff mode, for those who work at a gym. */
const headerRight = () => (
  <View style={styles.right}>
    <ForWhom canSwitch />
    <ModeButton to="staff" />
  </View>
);

export default function TabsLayout() {
  return (
    <Tabs screenOptions={{ ...useTabOptions(), headerRight }}>
      <Tabs.Screen name="schedule" options={{ title: 'Schedule', tabBarIcon: tabIcon('schedule') }} />
      <Tabs.Screen name="workouts" options={{ title: 'Workouts', tabBarIcon: tabIcon('workouts') }} />
      <Tabs.Screen name="check-in" options={{ title: 'Check in', tabBarIcon: tabIcon('check-in') }} />
      <Tabs.Screen name="membership" options={{ title: 'Membership', tabBarIcon: tabIcon('membership') }} />
      <Tabs.Screen name="profile" options={{ title: 'Profile', tabBarIcon: tabIcon('profile') }} />
    </Tabs>
  );
}

const styles = StyleSheet.create({ right: { flexDirection: 'row', alignItems: 'center' } });
