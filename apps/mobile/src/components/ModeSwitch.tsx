import { useRouter } from 'expo-router';
import { Pressable, Text } from 'react-native';
import type { Mode } from '@/lib/mode';
import { useSession } from '@/lib/session';
import { makeStyles } from '@/lib/theme';
import { Button, Muted, SectionTitle } from './ui';

/** Whether the account has both sides, and the way across. */
function useOtherSide(to: Mode) {
  const { me, selectMode } = useSession();
  const router = useRouter();
  const both = !!me?.memberOf.length && !!me.memberships.length;
  const cross = async () => {
    await selectMode(to);
    router.replace(to === 'staff' ? '/staff' : '/schedule');
  };
  return { both, cross };
}

/** The way to the other side of the app. Nothing at all for accounts that have only one. */
export function ModeSwitch({ to }: { to: Mode }) {
  const { both, cross } = useOtherSide(to);
  if (!both) return null;
  const staff = to === 'staff';
  return (
    <>
      <SectionTitle>{staff ? 'You also work at a gym' : 'You are also a member'}</SectionTitle>
      <Muted>{staff ? 'Staff mode has today’s classes, check-in and rosters.' : 'Member mode has your own bookings, membership and results.'} This phone remembers which one you used last.</Muted>
      <Button label={staff ? 'Switch to staff mode' : 'Switch to member mode'} variant="secondary" onPress={() => void cross()} />
    </>
  );
}

/** The same way across, in the bar above every tab, so that staff need not look for it. Nothing for accounts with only one side. */
export function ModeButton({ to }: { to: Mode }) {
  const styles = useStyles();
  const { both, cross } = useOtherSide(to);
  if (!both) return null;
  const staff = to === 'staff';
  return (
    <Pressable
      accessibilityRole="button"
      // Named by what it shows; the longer name belongs to the button in the profile and account screens.
      accessibilityLabel={staff ? 'Staff mode' : 'Member mode'}
      accessibilityHint={staff ? 'Switches the app to staff mode' : 'Switches the app to member mode'}
      hitSlop={8}
      onPress={() => void cross()}
      style={({ pressed }) => [styles.button, pressed && styles.pressed]}
    >
      <Text style={styles.text}>{staff ? 'Staff mode' : 'Member mode'}</Text>
    </Pressable>
  );
}

const useStyles = makeStyles(({ color, radius, space, type }) => ({
  button: { minHeight: 36, justifyContent: 'center', marginRight: space.lg, paddingHorizontal: space.md, borderRadius: radius.md, backgroundColor: color.brandSoft },
  pressed: { opacity: 0.7 },
  text: { ...type.small, fontWeight: '700', color: color.brandInk },
}));
