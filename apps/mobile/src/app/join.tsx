import { Redirect, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { KeyboardAvoidingView, Platform, Text, View } from 'react-native';
import { Button, Card, ErrorNotice, Field, Notice, Screen, SwitchRow } from '@/components/ui';
import { ApiError, unwrap, type PublicOrg } from '@/lib/api';
import { gymCodeFrom } from '@/lib/gymCode';
import { screenIn } from '@/lib/returnTo';
import { useSession } from '@/lib/session';
import { BrandProvider, makeStyles } from '@/lib/theme';
import { useAction } from '@/lib/useAction';

/** In the color of the gym to join, from when it is found. */
export default function JoinScreen() {
  const [org, setOrg] = useState<PublicOrg>();
  return (
    <BrandProvider brand={org?.brandColor}>
      <JoinForm org={org} setOrg={setOrg} />
    </BrandProvider>
  );
}

function JoinForm({ org, setOrg }: { org: PublicOrg | undefined; setOrg: (org: PublicOrg | undefined) => void }) {
  const styles = useStyles();
  const { me, api, join } = useSession();
  const { next } = useLocalSearchParams<{ next?: string }>();
  const [code, setCode] = useState('');
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [inviteCode, setInviteCode] = useState('');
  const [wantsNews, setWantsNews] = useState(false);
  const { busy, error, run, clearError } = useAction();

  if (me) return <Redirect href={screenIn(next) ?? '/schedule'} />;

  const findGym = () =>
    run('find', async () => {
      const slug = gymCodeFrom(code);
      try {
        setOrg(await unwrap(api.GET('/v1/public/orgs/{slug}', { params: { path: { slug } } })));
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) {
          throw new ApiError(err.code, `We could not find a gym with the code "${slug}". Check the code or link your gym gave you.`, 404);
        }
        throw err;
      }
    });

  const passwordOk = password.length >= 10;
  const ready = firstName.trim() !== '' && lastName.trim() !== '' && email.trim() !== '' && passwordOk;
  const submit = () => {
    if (!org || !ready) return;
    void run('join', () =>
      join({
        slug: org.slug,
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        email: email.trim(),
        password,
        ...(inviteCode.trim() ? { inviteCode: inviteCode.trim() } : {}),
        ...(wantsNews ? { marketingOptIn: true } : {}),
      }),
    );
  };

  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.flex}>
      <Screen>
        {!org ? (
          <Card>
            <Text style={styles.lead}>Enter the gym code your gym gave you. You can also paste its join link.</Text>
            <Field
              label="Gym code or join link"
              value={code}
              onChangeText={setCode}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              returnKeyType="go"
              onSubmitEditing={() => code.trim() && void findGym()}
            />
            <ErrorNotice error={error} />
            <Button label="Find gym" busyLabel="Looking…" busy={busy === 'find'} disabled={code.trim() === ''} onPress={() => void findGym()} />
          </Card>
        ) : (
          <>
            <Notice tone="brand" title={org.name}>
              You are joining this gym.
            </Notice>
            <Button
              label="Not your gym? Change"
              variant="link"
              disabled={busy !== null}
              onPress={() => {
                setOrg(undefined);
                // The yes was given to that gym, not to the next one.
                setWantsNews(false);
                clearError();
              }}
            />
            <Card>
              <Field label="First name" value={firstName} onChangeText={setFirstName} autoComplete="given-name" textContentType="givenName" autoCapitalize="words" />
              <Field label="Last name" value={lastName} onChangeText={setLastName} autoComplete="family-name" textContentType="familyName" autoCapitalize="words" />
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
                autoComplete="new-password"
                textContentType="newPassword"
                hint="At least 10 characters. If you already have an account, use its password."
              />
              <Field
                label="Invite code (optional)"
                value={inviteCode}
                onChangeText={setInviteCode}
                autoCapitalize="none"
                autoCorrect={false}
                hint="Only needed if the gym gave you one to claim a profile they created for you."
              />
              <SwitchRow label={`Send me news and offers from ${org.name} by email and text`} value={wantsNews} onChange={setWantsNews} disabled={busy !== null} />
              <ErrorNotice error={error} />
              <Button label={`Join ${org.name}`} busyLabel="Joining…" busy={busy === 'join'} disabled={!ready} onPress={submit} />
            </Card>
          </>
        )}
        <View style={styles.spacer} />
      </Screen>
    </KeyboardAvoidingView>
  );
}

const useStyles = makeStyles(({ color, space, font }) => ({
  flex: { flex: 1 },
  lead: { fontSize: font.size.md, color: color.text, lineHeight: 21 },
  spacer: { height: space.xl },
}));
