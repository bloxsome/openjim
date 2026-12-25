import { Tabs } from 'expo-router/js-tabs';
import { ForWhom } from '@/components/ForWhom';
import { tabIcon, useTabOptions } from '@/lib/tabs';

const switchPerson = () => <ForWhom canSwitch />;

export default function TabsLayout() {
  return (
    <Tabs screenOptions={{ ...useTabOptions(), headerRight: switchPerson }}>
      <Tabs.Screen name="schedule" options={{ title: 'Schedule', tabBarIcon: tabIcon('schedule') }} />
      <Tabs.Screen name="workouts" options={{ title: 'Workouts', tabBarIcon: tabIcon('workouts') }} />
      <Tabs.Screen name="bookings" options={{ title: 'My bookings', tabBarIcon: tabIcon('bookings') }} />
      <Tabs.Screen name="check-in" options={{ title: 'Check in', tabBarIcon: tabIcon('check-in') }} />
      <Tabs.Screen name="membership" options={{ title: 'Membership', tabBarIcon: tabIcon('membership') }} />
      <Tabs.Screen name="profile" options={{ title: 'Profile', tabBarIcon: tabIcon('profile') }} />
    </Tabs>
  );
}
