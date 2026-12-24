import { StyleSheet, Text, View } from 'react-native';
import { ConfirmEmail } from '@/components/ConfirmEmail';
import { ModeSwitch } from '@/components/ModeSwitch';
import { SourceLink } from '@/components/SourceLink';
import { Button, Card, Choice, Muted, Row, Screen, SectionTitle } from '@/components/ui';
import { useSession } from '@/lib/session';
import { useStaff } from '@/lib/staff';
import { theme } from '@/lib/theme';
import { useAction } from '@/lib/useAction';

export default function StaffAccountScreen() {
  const { me, selectStaffGym, signOut } = useSession();
  const { gym, orgId } = useStaff();
  const { busy, run } = useAction();
  const gyms = me?.memberships ?? [];
  return (
    <Screen>
      <Card>
        <Text accessibilityRole="header" style={styles.name}>
          {me?.user.name}
        </Text>
        <Row label="Email" value={me?.user.email ?? ''} />
        <Row label="Gym" value={gym.org.name} />
        <Row label="Role" value={gym.role.name} />
      </Card>
      {me?.emailVerified === false ? <ConfirmEmail email={me.user.email} /> : null}
      {gyms.length > 1 ? (
        <>
          <SectionTitle>Switch gym</SectionTitle>
          <View accessibilityRole="radiogroup" style={styles.gyms}>
            {gyms.map((g) => (
              <Choice key={g.org.id} label={g.org.name} detail={g.role.name} selected={g.org.id === orgId} onPress={() => void selectStaffGym(g.org.id)} />
            ))}
          </View>
        </>
      ) : null}
      <ModeSwitch to="member" />
      <View style={styles.signOut}>
        <Button label="Sign out" variant="secondary" busyLabel="Signing out…" busy={busy === 'sign-out'} onPress={() => void run('sign-out', signOut)} />
        <Muted style={styles.centered}>Plans, billing and settings are in the web console.</Muted>
        <SourceLink />
      </View>
    </Screen>
  );
}

const { color, space, font } = theme;
const styles = StyleSheet.create({
  name: { fontSize: font.size.xl, fontWeight: '700', color: color.text },
  gyms: { gap: space.sm },
  signOut: { marginTop: space.xl, gap: space.sm },
  centered: { textAlign: 'center' },
});
