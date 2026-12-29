import { useState } from 'react';
import { Text } from 'react-native';
import { useSession } from '@/lib/session';
import { makeStyles } from '@/lib/theme';
import { DeleteAccountLink } from './DeleteAccountLink';
import { Button, Centered } from './ui';

/** Shown to someone who signed in with an account that belongs to no gym, or whose gyms this device could not ask for. */
export function NoGym() {
  const styles = useStyles();
  const { me, offline, refreshMe, signOut } = useSession();
  const [retrying, setRetrying] = useState(false);
  if (offline) {
    return (
      <Centered title="No connection">
        <Text style={styles.text}>Could not reach the server. Check your connection and try again.</Text>
        <Button
          label="Try again"
          busy={retrying}
          onPress={async () => {
            setRetrying(true);
            await refreshMe();
            setRetrying(false);
          }}
        />
        <Button label="Sign out" variant="link" onPress={() => void signOut()} />
      </Centered>
    );
  }
  return (
    <Centered title="You are not in a gym yet">
      <Text style={styles.text}>You are signed in as {me?.user.email}, but this account does not belong to a gym.</Text>
      <Text style={styles.text}>To book classes as a member, sign out and join your gym with its gym code.</Text>
      <Button label="Sign out" onPress={() => void signOut()} />
      <DeleteAccountLink />
    </Centered>
  );
}

const useStyles = makeStyles(({ color, font }) => ({
  text: { fontSize: font.size.md, lineHeight: 22, color: color.text },
}));
