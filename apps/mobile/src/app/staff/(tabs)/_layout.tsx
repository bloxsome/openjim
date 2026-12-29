import { Tabs } from 'expo-router/js-tabs';
import { ModeButton } from '@/components/ModeSwitch';
import { useOpenOnTop } from '@/lib/onTop';
import { useStaff } from '@/lib/staff';
import { tabIcon, useTabOptions } from '@/lib/tabs';

/** Each tab only for those who can do something there. */
export default function StaffTabsLayout() {
  const { gym, can } = useStaff();
  useOpenOnTop();
  return (
    <Tabs screenOptions={{ ...useTabOptions(), headerRight: () => <ModeButton to="member" /> }}>
      <Tabs.Screen name="index" options={{ title: 'Today', tabBarIcon: tabIcon('schedule') }} />
      <Tabs.Protected guard={can('attendance.manage') || can('people.read')}>
        <Tabs.Screen name="check-in" options={{ title: can('attendance.manage') ? 'Check in' : 'People', tabBarIcon: tabIcon('check-in') }} />
      </Tabs.Protected>
      <Tabs.Protected guard={gym.coach}>
        <Tabs.Screen name="classes" options={{ title: 'My classes', tabBarIcon: tabIcon('bookings') }} />
      </Tabs.Protected>
      <Tabs.Screen name="account" options={{ title: 'Account', tabBarIcon: tabIcon('profile') }} />
    </Tabs>
  );
}
