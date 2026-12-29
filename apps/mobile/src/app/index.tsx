import { Redirect } from 'expo-router';
import { Text } from 'react-native';
import { NoGym } from '@/components/NoGym';
import { Button, Centered, Loading } from '@/components/ui';
import { openingMode } from '@/lib/mode';
import { useNotifications } from '@/lib/notifications';
import { useSession } from '@/lib/session';
import { useTheme } from '@/lib/theme';

export default function Index() {
  const { color, type } = useTheme();
  const { me, mode, selectMode } = useSession();
  const { opening } = useNotifications();
  if (me === undefined || opening) return <Loading />;
  if (me === null) return <Redirect href="/sign-in" />;
  switch (openingMode(me, mode)) {
    case 'member':
      return <Redirect href="/schedule" />;
    case 'staff':
      return <Redirect href="/staff" />;
    case 'none':
      return <NoGym />;
    case 'choose':
      return (
        <Centered title="How do you want to use the app?">
          <Text style={{ ...type.body, color: color.text }}>
            You work at a gym and are a member of one. You can switch at any time with the button at the top of the screen.
          </Text>
          <Button label="As staff" onPress={() => void selectMode('staff')} />
          <Button label="As a member" variant="secondary" onPress={() => void selectMode('member')} />
        </Centered>
      );
  }
}
