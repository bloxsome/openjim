import { useRouter } from 'expo-router';
import type { Mode } from '@/lib/mode';
import { useSession } from '@/lib/session';
import { Button, Muted, SectionTitle } from './ui';

/** The way to the other side of the app. Nothing at all for accounts that have only one. */
export function ModeSwitch({ to }: { to: Mode }) {
  const { me, selectMode } = useSession();
  const router = useRouter();
  if (!me?.memberOf.length || !me.memberships.length) return null;
  const staff = to === 'staff';
  return (
    <>
      <SectionTitle>{staff ? 'You also work at a gym' : 'You are also a member'}</SectionTitle>
      <Muted>{staff ? 'Staff mode has today’s classes, check-in and rosters.' : 'Member mode has your own bookings, membership and results.'} This phone remembers which one you used last.</Muted>
      <Button
        label={staff ? 'Switch to staff mode' : 'Switch to member mode'}
        variant="secondary"
        onPress={async () => {
          await selectMode(to);
          router.replace(staff ? '/staff' : '/schedule');
        }}
      />
    </>
  );
}
