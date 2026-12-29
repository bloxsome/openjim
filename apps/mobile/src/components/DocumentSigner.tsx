import { useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { unwrap, type Child, type MyDocument } from '@/lib/api';
import { useSession } from '@/lib/session';
import { makeStyles } from '@/lib/theme';
import { useAction } from '@/lib/useAction';
import { Button, ErrorNotice, Field, Notice } from './ui';

interface Props {
  orgId: string;
  document: MyDocument;
  /** The child whose guardian signs here. */
  child?: Child | undefined;
  /** Prefills the signature field. */
  defaultName?: string;
  onSigned: () => void | Promise<void>;
  /** Called when signing is refused, e.g. because the gym has published a newer version. */
  onStale?: () => void | Promise<void>;
}

/** Shows a document in a scrolling box with the typed-name signature form below it. */
export function DocumentSigner({ orgId, document, child, defaultName = '', onSigned, onStale }: Props) {
  const styles = useStyles();
  const { api } = useSession();
  const [name, setName] = useState(defaultName);
  const { busy, error, run } = useAction();
  const valid = name.trim().length >= 2;

  const sign = () =>
    run('sign', async () => {
      try {
        await unwrap(
          api.POST('/v1/my/orgs/{orgId}/documents/{documentId}/sign', {
            params: { path: { orgId, documentId: document.id } },
            body: { signedName: name.trim(), version: document.version },
          }),
        );
      } catch (err) {
        await onStale?.();
        throw err;
      }
      await onSigned();
    });

  return (
    <View style={styles.wrap}>
      <ScrollView style={styles.body} contentContainerStyle={styles.bodyContent} accessibilityLabel={`${document.name} text`}>
        <Text style={styles.text}>{document.body}</Text>
      </ScrollView>
      {document.signed ? (
        <Notice tone="success" title="Signed">
          {child ? `A guardian has signed version ${document.version} of this document for ${child.firstName}.` : `You have signed version ${document.version} of this document.`}
        </Notice>
      ) : (
        <View style={styles.form}>
          <Field
            label={child ? `Type your own full name to sign for ${child.firstName}` : 'Type your full name to sign'}
            value={name}
            onChangeText={setName}
            autoCapitalize="words"
            autoComplete="name"
            autoCorrect={false}
            returnKeyType="done"
            hint={`Typing your name here counts as your signature${child ? ` as ${child.firstName}’s guardian` : ''}.`}
          />
          <ErrorNotice error={error} />
          <Button label="Sign" busyLabel="Signing…" busy={busy === 'sign'} disabled={!valid} onPress={sign} accessibilityLabel={`Sign ${document.name}`} />
        </View>
      )}
    </View>
  );
}

const useStyles = makeStyles(({ color, radius, space, font }) => ({
  wrap: { flex: 1, gap: space.md },
  body: { flex: 1, minHeight: 120, backgroundColor: color.surface, borderColor: color.border, borderWidth: 1, borderRadius: radius.lg },
  bodyContent: { padding: space.lg },
  text: { fontSize: font.size.md, lineHeight: 22, color: color.text },
  form: { gap: space.md },
}));
