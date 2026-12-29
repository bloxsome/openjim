import Constants from 'expo-constants';
import { Redirect, useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useState, type ReactNode } from 'react';
import { BackHandler, KeyboardAvoidingView, Platform, Text, View } from 'react-native';
import { Button, Card, ErrorNotice, Field, Notice, Screen } from '@/components/ui';
import { unwrap } from '@/lib/api';
import { screenIn } from '@/lib/returnTo';
import { useSession } from '@/lib/session';
import { makeStyles } from '@/lib/theme';
import { useAction } from '@/lib/useAction';

export default function SignInScreen() {
  const styles = useStyles();
  const { me, signIn } = useSession();
  const router = useRouter();
  const { next } = useLocalSearchParams<{ next?: string }>();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [forgot, setForgot] = useState(false);
  const { busy, error, run, clearError } = useAction();

  if (me) return <Redirect href={screenIn(next) ?? '/'} />;

  const ready = email.trim().length > 0 && password.length > 0;
  const submit = () => {
    if (ready) void run('sign-in', () => signIn(email.trim(), password));
  };

  if (forgot) {
    return (
      <Page>
        <ForgotPassword email={email} onChangeEmail={setEmail} onBack={() => setForgot(false)} />
      </Page>
    );
  }

  return (
    <Page>
      <View style={styles.header}>
        <Text accessibilityRole="header" style={styles.title}>
          {Constants.expoConfig?.name ?? 'OpenJim'}
        </Text>
        <Text style={styles.muted}>Sign in to book classes and manage your membership.</Text>
      </View>
      <Card>
        <Field
          label="Email"
          value={email}
          onChangeText={setEmail}
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="email"
          keyboardType="email-address"
          textContentType="username"
        />
        <Field
          label="Password"
          value={password}
          onChangeText={setPassword}
          secureTextEntry
          autoComplete="current-password"
          textContentType="password"
          onSubmitEditing={submit}
        />
        <ErrorNotice error={error} />
        <Button label="Sign in" busyLabel="Signing in…" busy={busy === 'sign-in'} disabled={!ready} onPress={submit} />
        <Button
          label="Forgot password?"
          variant="link"
          disabled={busy !== null}
          onPress={() => {
            clearError();
            setPassword('');
            setForgot(true);
          }}
        />
      </Card>
      <View style={styles.footer}>
        <Text style={styles.muted}>New here?</Text>
        <Button label="Join a gym" variant="secondary" onPress={() => router.push({ pathname: '/join', params: next ? { next } : {} })} disabled={busy !== null} />
      </View>
    </Page>
  );
}

function Page({ children }: { children: ReactNode }) {
  const styles = useStyles();
  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.flex}>
      <Screen>{children}</Screen>
    </KeyboardAvoidingView>
  );
}

/** Asks for a link to choose a new password. The link opens the gym's website, not this app. */
function ForgotPassword({ email, onChangeEmail, onBack }: { email: string; onChangeEmail: (email: string) => void; onBack: () => void }) {
  const styles = useStyles();
  // A step, not a route: without this, Android's back button would leave the app.
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      onBack();
      return true;
    });
    return () => subscription.remove();
  }, [onBack]);
  const { api } = useSession();
  const [sentTo, setSentTo] = useState<string | null>(null);
  const { busy, error, run } = useAction();

  const address = email.trim();
  const submit = () => {
    if (!address) return;
    void run('forgot', async () => {
      setSentTo(null);
      await unwrap(api.POST('/v1/auth/forgot-password', { body: { email: address } }));
      setSentTo(address);
    });
  };

  return (
    <>
      <View style={styles.header}>
        <Text accessibilityRole="header" style={styles.title}>
          Forgot password
        </Text>
        <Text style={styles.muted}>Enter your email and we will send you a link to choose a new password.</Text>
      </View>
      <Card>
        <Field
          label="Email"
          value={email}
          onChangeText={onChangeEmail}
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="email"
          keyboardType="email-address"
          textContentType="username"
          onSubmitEditing={submit}
        />
        <ErrorNotice error={error} />
        {sentTo ? (
          <Notice tone="success">
            If there is an account for {sentTo}, a link is on its way. Open it on this phone or any other device.
          </Notice>
        ) : null}
        <Button label="Send the link" busyLabel="Sending…" busy={busy === 'forgot'} disabled={!address} onPress={submit} />
        <Button label="Back to sign in" variant="link" disabled={busy !== null} onPress={onBack} />
      </Card>
    </>
  );
}

const useStyles = makeStyles(({ color, space, type, font }) => ({
  flex: { flex: 1 },
  header: { gap: space.xs, marginTop: space.xl, marginBottom: space.sm },
  title: { ...type.display, color: color.text },
  muted: { fontSize: font.size.md, color: color.textMuted },
  footer: { gap: space.sm, marginTop: space.lg },
}));
