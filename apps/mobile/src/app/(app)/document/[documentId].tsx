import { useLocalSearchParams, useRouter } from 'expo-router';
import { KeyboardAvoidingView, Platform, Text, View } from 'react-native';
import { DocumentSigner } from '@/components/DocumentSigner';
import { Button, Empty, ErrorNotice, Loading } from '@/components/ui';
import { unwrap } from '@/lib/api';
import { useGym } from '@/lib/gym';
import { useSession } from '@/lib/session';
import { makeStyles } from '@/lib/theme';
import { useQuery } from '@/lib/useQuery';

/** Read a document again, or sign one that is optional. Required documents are signed in the waiver step. */
export default function DocumentScreen() {
  const styles = useStyles();
  const { documentId } = useLocalSearchParams<{ documentId: string }>();
  const { api, me } = useSession();
  const { orgId, child } = useGym();
  const router = useRouter();

  const query = useQuery(`document:${orgId}:${documentId}`, async () => {
    const documents = await unwrap(api.GET('/v1/my/orgs/{orgId}/documents', { params: { path: { orgId } } }));
    return documents.find((d) => d.id === documentId) ?? null;
  });

  if (query.loading) return <Loading />;
  const document = query.data;
  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.screen}>
      <View style={styles.column}>
        <ErrorNotice error={query.error} />
        {document ? (
          <>
            <Text accessibilityRole="header" style={styles.title}>
              {document.name}
            </Text>
            <DocumentSigner
              key={`${document.id}:${document.version}:${document.signed}`}
              orgId={orgId}
              document={document}
              child={child}
              defaultName={me?.user.name ?? ''}
              onSigned={query.reload}
              onStale={query.reload}
            />
          </>
        ) : query.error ? null : (
          <>
            <Empty title="This document is no longer in use">The documents to sign are listed in your profile.</Empty>
            <Button label="Back to profile" variant="secondary" onPress={() => router.navigate('/profile')} />
          </>
        )}
      </View>
    </KeyboardAvoidingView>
  );
}

const useStyles = makeStyles(({ color, space, type }) => ({
  screen: { flex: 1, backgroundColor: color.background },
  column: { flex: 1, width: '100%', maxWidth: 640, alignSelf: 'center', padding: space.lg, gap: space.md },
  title: { ...type.heading, color: color.text },
}));
