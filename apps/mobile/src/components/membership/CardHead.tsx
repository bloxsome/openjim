import type { ReactNode } from 'react';
import { Text, View } from 'react-native';
import { makeStyles } from '@/lib/theme';

/** The first line of a membership's or a plan's card: its name, and on the right its state or price. */
export function CardHead({ name, children }: { name: string; children: ReactNode }) {
  const styles = useStyles();
  return (
    <View style={styles.head}>
      <Text style={styles.name}>{name}</Text>
      {children}
    </View>
  );
}

const useStyles = makeStyles(({ color, space, font }) => ({
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.md, flexWrap: 'wrap' },
  name: { fontSize: font.size.md, fontWeight: '700', color: color.text, flexShrink: 1 },
}));
