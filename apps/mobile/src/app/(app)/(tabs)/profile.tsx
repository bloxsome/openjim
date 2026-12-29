import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { ConfirmEmail } from '@/components/ConfirmEmail';
import { DeleteAccountLink } from '@/components/DeleteAccountLink';
import { ModeSwitch } from '@/components/ModeSwitch';
import { SourceLink } from '@/components/SourceLink';
import { MessagePreferencesCard } from '@/components/MessagePreferencesCard';
import { NotificationsCard } from '@/components/NotificationsCard';
import { TrainingPreferencesCard } from '@/components/TrainingPreferencesCard';
import { Badge, Button, Card, Choice, Empty, ErrorNotice, Field, Loading, Notice, Row, Screen, SectionTitle } from '@/components/ui';
import { unwrap, type MyDocument } from '@/lib/api';
import { useGym } from '@/lib/gym';
import { useSession } from '@/lib/session';
import { spoken } from '@/lib/spoken';
import { makeStyles } from '@/lib/theme';
import { useAction } from '@/lib/useAction';
import { useGymMessages } from '@/lib/useGymMessages';
import { useQuery } from '@/lib/useQuery';

export default function ProfileScreen() {
  const router = useRouter();
  const styles = useStyles();
  const { api, me, selectGym, signOut, refreshMe } = useSession();
  const { orgId, gym, child, family } = useGym();
  const { busy, error, run, clearError } = useAction();
  const [done, setDone] = useState<string | null>(null);
  const [form, setForm] = useState<{ firstName: string; lastName: string; phone: string } | null>(null);

  const query = useQuery(`profile:${orgId}`, async () => {
    const params = { params: { path: { orgId } } };
    const [profile, documents] = await Promise.all([
      unwrap(api.GET('/v1/my/orgs/{orgId}/profile', params)),
      unwrap(api.GET('/v1/my/orgs/{orgId}/documents', params)),
    ]);
    return { profile, documents };
  });

  const preferences = useQuery(`message-preferences:${orgId}`, () =>
    unwrap(api.GET('/v1/my/orgs/{orgId}/message-preferences', { params: { path: { orgId } } })),
  );

  const messages = useGymMessages();

  const training = useQuery(`training:${orgId}`, () => unwrap(api.GET('/v1/my/orgs/{orgId}/training', { params: { path: { orgId } } })));

  if (query.loading) return <Loading label="Loading your profile…" />;
  const person = query.data?.profile.person;
  const documents = query.data?.documents ?? [];
  const gyms = me?.memberOf ?? [];

  const save = () => {
    if (!form) return;
    void run('save', async () => {
      setDone(null);
      await unwrap(
        api.PATCH('/v1/my/orgs/{orgId}/profile', {
          params: { path: { orgId } },
          body: { firstName: form.firstName.trim(), lastName: form.lastName.trim(), phone: form.phone.trim() },
        }),
      );
      await query.reload();
      setForm(null);
      setDone('Your profile was updated.');
    });
  };

  return (
    <Screen refreshing={query.refreshing} onRefresh={() => void Promise.all([query.refresh(), preferences.reload(), messages.reload(), training.reload(), refreshMe(), family.refresh()])}>
      <ErrorNotice error={query.error} />
      {done && !error ? <Notice tone="success">{done}</Notice> : null}

      {person ? (
        form ? (
          <Card>
            <Field label="First name" value={form.firstName} onChangeText={(firstName) => setForm({ ...form, firstName })} autoComplete="given-name" autoCapitalize="words" />
            <Field label="Last name" value={form.lastName} onChangeText={(lastName) => setForm({ ...form, lastName })} autoComplete="family-name" autoCapitalize="words" />
            <Field label="Phone" value={form.phone} onChangeText={(phone) => setForm({ ...form, phone })} autoComplete="tel" keyboardType="phone-pad" />
            <ErrorNotice error={error} />
            <Button
              label="Save"
              busyLabel="Saving…"
              busy={busy === 'save'}
              disabled={form.firstName.trim() === '' || form.lastName.trim() === ''}
              onPress={save}
            />
            <Button
              label="Cancel"
              variant="link"
              disabled={busy !== null}
              onPress={() => {
                setForm(null);
                clearError();
              }}
            />
          </Card>
        ) : (
          <Card>
            <Text accessibilityRole="header" style={styles.name}>
              {person.firstName} {person.lastName}
            </Text>
            <Row label="Email" value={person.email ?? (child ? 'Not set' : (me?.user.email ?? '—'))} />
            <Row label="Phone" value={person.phone || 'Not set'} />
            <Row label="Gym" value={gym.orgName} />
            <Button
              label="Edit profile"
              variant="secondary"
              onPress={() => {
                setDone(null);
                setForm({ firstName: person.firstName, lastName: person.lastName, phone: person.phone ?? '' });
              }}
            />
          </Card>
        )
      ) : null}

      {me?.emailVerified === false && !child ? <ConfirmEmail email={me.user.email} /> : null}

      {messages.data?.open || messages.data?.started ? (
        <Card>
          <Text style={styles.documentName}>{child ? `Messages about ${child.firstName}` : `Messages with ${gym.orgName}`}</Text>
          {messages.data.unread ? <Badge label="New answer" tone="brand" /> : null}
          <Button label={messages.data.unread ? 'Read the answer' : messages.data.open ? 'Write to the gym' : 'Read messages'} variant="secondary" onPress={() => router.push('/messages')} />
        </Card>
      ) : null}

      {child ? null : (
        <>
          <SectionTitle>Messages</SectionTitle>
          <MessagePreferencesCard query={preferences} orgId={orgId} />
          <NotificationsCard as="member" orgId={orgId} gymName={gym.orgName} />
        </>
      )}

      <SectionTitle>Workouts</SectionTitle>
      <TrainingPreferencesCard query={training} orgId={orgId} />

      <SectionTitle>Documents</SectionTitle>
      {documents.length === 0 ? <Empty title="No documents">{gym.orgName} has nothing to sign.</Empty> : null}
      {documents.map((d) => (
        <DocumentLink key={d.id} document={d} />
      ))}

      {gyms.length > 1 ? (
        <>
          <SectionTitle>Switch gym</SectionTitle>
          <View accessibilityRole="radiogroup" style={styles.gyms}>
            {gyms.map((g) => (
              <Choice key={g.orgId} label={g.orgName} selected={g.orgId === orgId} onPress={() => void selectGym(g.orgId)} />
            ))}
          </View>
        </>
      ) : null}

      <ModeSwitch to="staff" />

      <View style={styles.signOut}>
        <Button label="Sign out" variant="secondary" busyLabel="Signing out…" busy={busy === 'sign-out'} onPress={() => void run('sign-out', signOut)} />
        {child ? null : <DeleteAccountLink />}
        <Text style={[styles.muted, styles.centered]}>Signed in as {me?.user.email}</Text>
        <SourceLink />
      </View>
    </Screen>
  );
}

function DocumentLink({ document: d }: { document: MyDocument }) {
  const styles = useStyles();
  const router = useRouter();
  const state = d.signed ? 'Signed' : 'Not signed';
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={spoken(d.name, `Version ${d.version}`, state)}
      accessibilityHint={d.signed ? 'Opens the document' : 'Opens the document to sign it'}
      onPress={() => router.push({ pathname: '/document/[documentId]', params: { documentId: d.id } })}
      style={({ pressed }) => [styles.document, pressed && styles.pressed]}
    >
      <View style={styles.documentText}>
        <Text style={styles.documentName}>{d.name}</Text>
        <Text style={styles.muted}>Version {d.version}</Text>
      </View>
      <Badge label={state} tone={d.signed ? 'success' : 'neutral'} />
    </Pressable>
  );
}

const useStyles = makeStyles(({ color, radius, space, type, font }) => ({
  name: { ...type.title, color: color.text },
  muted: { fontSize: font.size.sm, color: color.textMuted },
  centered: { textAlign: 'center' },
  document: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    backgroundColor: color.surface,
    borderColor: color.border,
    borderWidth: 1,
    borderRadius: radius.lg,
    padding: space.lg,
  },
  documentText: { flex: 1, gap: 2 },
  documentName: { fontSize: font.size.md, fontWeight: '600', color: color.text },
  pressed: { opacity: 0.75 },
  gyms: { gap: space.sm },
  signOut: { marginTop: space.xl, gap: space.sm },
}));
