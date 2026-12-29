import { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Platform, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { Child, Gym, MyDocument } from '@/lib/api';
import { useCheckinCredential } from '@/lib/checkinCredential';
import { classActions } from '@/lib/classActions';
import type { FamilyAtGym } from '@/lib/family';
import { useSession } from '@/lib/session';
import { makeStyles } from '@/lib/theme';
import { CheckinCode } from './CheckinCode';
import { DeleteAccountLink } from './DeleteAccountLink';
import { DocumentSigner } from './DocumentSigner';
import { PersonSwitch } from './PersonSwitch';
import { Button, ErrorNotice, Loading, Muted } from './ui';

/** Blocks the app until every required document is signed, one at a time. */
export function WaiverStep({ gym, family, pending, onChanged }: { gym: Gym; family: FamilyAtGym; pending: MyDocument[]; onChanged: () => Promise<void> }) {
  const styles = useStyles();
  const { api, me, signOut } = useSession();
  // A gym that only warns lets them in all the same, so the code must stay within reach.
  const [codeWorks, setCodeWorks] = useState(false);
  const [showCode, setShowCode] = useState(false);
  useEffect(() => {
    classActions(api, gym.orgId).checkinRules().then((rules) => setCodeWorks(rules.waiverPolicy !== 'block'), () => {});
  }, [api, gym.orgId]);
  const { child } = family;
  const document = pending[0];
  if (!document) return null;
  if (showCode) return <Code gym={gym} child={child} onBack={() => setShowCode(false)} />;
  return (
    <SafeAreaView style={styles.screen}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.flex}>
        <View style={styles.column}>
          <PersonSwitch family={family} />
          <View style={styles.header}>
            <Text accessibilityRole="header" style={styles.title}>
              {child ? `Sign for ${child.firstName}` : 'Sign your waiver'}
            </Text>
            <Text style={styles.muted}>
              {gym.orgName} asks you to read and sign this before {child ? `${child.firstName} can` : 'you'} book{codeWorks ? '' : ' or check in'}.
              {pending.length > 1 ? ` ${pending.length} documents left.` : ''}
            </Text>
            <Text style={styles.name}>{document.name}</Text>
          </View>
          {/* Keyed so the typed name and scroll position reset for the next document. */}
          <DocumentSigner key={`${document.id}:${document.version}`} orgId={gym.orgId} child={child} document={document} defaultName={me?.user.name ?? ''} onSigned={onChanged} onStale={onChanged} />
          {codeWorks ? <Button label={child ? `Show ${child.firstName}’s check-in code` : 'Show my check-in code'} variant="secondary" onPress={() => setShowCode(true)} /> : null}
          <Button label="Sign out" variant="link" onPress={() => void signOut()} />
          {child ? null : <DeleteAccountLink />}
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

function Code({ gym, child, onBack }: { gym: Gym; child: Child | undefined; onBack: () => void }) {
  const styles = useStyles();
  const { api } = useSession();
  const { credential, error } = useCheckinCredential(api, gym, child);
  return (
    <SafeAreaView style={styles.screen}>
      <View style={[styles.column, styles.code]}>
        <Text accessibilityRole="header" style={styles.title}>
          {child ? `${child.firstName}’s check-in code` : 'Your check-in code'}
        </Text>
        {credential ? <CheckinCode credential={credential} /> : error ? <ErrorNotice error={error} /> : <Loading label="Getting your code…" />}
        <Muted>{gym.orgName} lets {child?.firstName ?? 'you'} check in, but still needs your signature.</Muted>
        <Button label="Back to the waiver" variant="secondary" onPress={onBack} />
      </View>
    </SafeAreaView>
  );
}

const useStyles = makeStyles(({ color, space, type, font }) => ({
  screen: { flex: 1, backgroundColor: color.background },
  flex: { flex: 1 },
  column: { flex: 1, width: '100%', maxWidth: 640, alignSelf: 'center', padding: space.lg, gap: space.md },
  code: { justifyContent: 'center' },
  header: { gap: space.xs },
  title: { ...type.title, color: color.text },
  muted: { fontSize: font.size.sm, color: color.textMuted, lineHeight: 18 },
  name: { fontSize: font.size.lg, fontWeight: '600', color: color.text, marginTop: space.sm },
}));
