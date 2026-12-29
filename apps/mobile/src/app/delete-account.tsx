import { DELETION_FACTS, endsAt, keptAt } from '@openjim/contracts/deletion';
import { Stack, useRouter } from 'expo-router';
import { useState } from 'react';
import { KeyboardAvoidingView, Platform, Text, View } from 'react-native';
import { SignInFirst } from '@/components/SignInFirst';
import { Button, Card, ErrorNotice, Field, Loading, Notice, Screen, useTextStyles } from '@/components/ui';
import { toApiError, unwrap, type AccountDeletion } from '@/lib/api';
import { useSession } from '@/lib/session';
import { makeStyles } from '@/lib/theme';
import { useAction } from '@/lib/useAction';
import { useQuery } from '@/lib/useQuery';
import { useWasSignedIn } from '@/lib/useWasSignedIn';

/** For everyone with an account: members, staff, and people who belong to no gym any more. So it stands outside both areas. */
export default function DeleteAccountScreen() {
  const router = useRouter();
  const text = useTextStyles();
  const { me } = useSession();
  const signedOut = useWasSignedIn();
  /** What to say once it is done. The session, and with it the name of whoever had it, is gone by then. */
  const [farewell, setFarewell] = useState<string | null>(null);
  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1 }}>
      <Stack.Screen options={{ title: farewell ? 'Account deleted' : 'Delete my account', headerBackVisible: !farewell, headerBackTitle: 'Back' }} />
      {farewell ? (
        <Screen>
          <Text accessibilityRole="header" style={text.title}>
            Your account is deleted
          </Text>
          <Notice tone="success">{farewell}</Notice>
          <Button label="Go to sign in" onPress={() => router.replace('/sign-in')} />
        </Screen>
      ) : me === undefined ? (
        <Loading />
      ) : me === null ? (
        <SignInFirst signedOut={signedOut} />
      ) : (
        <Decide email={me.user.email} onDeleted={setFarewell} />
      )}
    </KeyboardAvoidingView>
  );
}

function Decide({ email, onDeleted }: { email: string; onDeleted: (farewell: string) => void }) {
  const text = useTextStyles();
  const { api, deleteAccount } = useSession();
  const [password, setPassword] = useState('');
  const { busy, error, run } = useAction();
  const query = useQuery('deletion', () => unwrap(api.GET('/v1/me/deletion')));
  const { data } = query;

  if (query.loading) return <Loading />;
  if (!data) {
    return (
      <Screen>
        <ErrorNotice error={query.error} />
        <Button label="Try again" variant="secondary" onPress={() => void query.refresh()} />
      </Screen>
    );
  }

  const submit = () => {
    if (!password) return;
    void run('delete', async () => {
      try {
        await deleteAccount(password, () => onDeleted(`You are signed out everywhere.${data.confirmationEmail ? ` One last email to ${email} confirms it.` : ''}`));
      } catch (err) {
        // Something has changed since the screen was opened, so show how things are now.
        if (toApiError(err).status === 409) await query.reload();
        throw err;
      }
    });
  };

  return (
    <Screen refreshing={query.refreshing} onRefresh={() => void query.refresh()}>
      <ErrorNotice error={query.error} />
      <Text style={text.muted}>You are signed in as {email}.</Text>
      {data.gyms.map((gym) => (
        <AtGym key={gym.orgId} gym={gym} />
      ))}
      <Card>
        <Text accessibilityRole="header" style={text.heading}>
          Before you decide
        </Text>
        <Lines of={DELETION_FACTS} />
        {data.canDelete ? (
          <>
            <Field
              label="Password"
              value={password}
              onChangeText={setPassword}
              secureTextEntry
              autoComplete="current-password"
              textContentType="password"
              maxLength={200}
              onSubmitEditing={submit}
            />
            <ErrorNotice error={error} />
            <Button label="Delete my account" busyLabel="Deleting…" variant="danger" busy={busy === 'delete'} disabled={!password} onPress={submit} />
          </>
        ) : (
          <>
            <Text style={text.body}>You can delete your account once everything under “To do first” is done.</Text>
            <Button label="Check again" variant="secondary" busy={query.refreshing} onPress={() => void query.refresh()} />
          </>
        )}
      </Card>
    </Screen>
  );
}

function AtGym({ gym }: { gym: AccountDeletion['gyms'][number] }) {
  const text = useTextStyles();
  const kept = keptAt(gym);
  return (
    <Card>
      <Text accessibilityRole="header" style={text.heading}>
        {gym.orgName}
      </Text>
      {gym.blockers.length > 0 ? <Notice tone="warning" title="To do first" action={<Lines of={gym.blockers.map((b) => b.message)} />} /> : null}
      <Text style={text.name}>What ends</Text>
      <Lines of={endsAt(gym)} />
      <Text style={text.name}>What the gym keeps</Text>
      <Lines of={kept.length > 0 ? kept : ['Nothing with your name.']} />
    </Card>
  );
}

const Lines = ({ of }: { of: string[] }) => {
  const text = useTextStyles();
  const styles = useStyles();
  return (
    <View style={styles.lines}>
      {of.map((line) => (
        <View key={line} style={styles.line}>
          <Text aria-hidden style={text.body}>
            •
          </Text>
          <Text style={[text.body, styles.words]}>{line}</Text>
        </View>
      ))}
    </View>
  );
};

const useStyles = makeStyles(({ space }) => ({
  lines: { gap: space.xs },
  line: { flexDirection: 'row', gap: space.sm },
  words: { flex: 1 },
}));
