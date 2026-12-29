import type { ReactNode } from 'react';
import { Text, View } from 'react-native';
import { makeStyles } from '@/lib/theme';
import { Muted } from './ui';

/** One message of a conversation: on the right what this side wrote, on the left what the other did. `children` say more below it. */
export function MessageBubble({ ours, subject, body, about, children }: { ours: boolean; subject?: string | null; body: string | null; about: string; children?: ReactNode }) {
  const styles = useStyles();
  return (
    <View style={ours ? styles.ours : styles.theirs}>
      <View style={[styles.bubble, ours ? styles.bubbleOurs : styles.bubbleTheirs]}>
        {subject ? <Text style={styles.subject}>{subject}</Text> : null}
        <Text selectable style={styles.words}>
          {body}
        </Text>
      </View>
      <Muted>{about}</Muted>
      {children}
    </View>
  );
}

const useStyles = makeStyles(({ color, radius, space, type }) => ({
  ours: { alignItems: 'flex-end', gap: 2 },
  theirs: { alignItems: 'flex-start', gap: 2 },
  bubble: { maxWidth: '88%', borderRadius: radius.lg, borderWidth: 1, paddingHorizontal: space.md, paddingVertical: space.sm },
  bubbleOurs: { backgroundColor: color.brandSoft, borderColor: color.brandSoft },
  bubbleTheirs: { backgroundColor: color.surface, borderColor: color.border },
  subject: { ...type.small, fontWeight: '600', color: color.text },
  words: { ...type.body, color: color.text },
}));
