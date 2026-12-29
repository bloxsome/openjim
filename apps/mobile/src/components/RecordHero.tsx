import { Text, View } from 'react-native';
import { Muted } from '@/components/ui';
import { makeStyles } from '@/lib/theme';

/** The top of a record's history: what it is, the best so far in large type, and where that comes from. */
export function RecordHero({ name, best, detail }: { name: string; best: string; detail: string }) {
  const styles = useStyles();
  return (
    <View>
      <Text accessibilityRole="header" style={styles.title}>
        {name}
      </Text>
      <Text style={styles.hero}>{best}</Text>
      <Muted>{detail}</Muted>
    </View>
  );
}

const useStyles = makeStyles(({ color, type }) => ({
  title: { ...type.heading, color: color.text },
  hero: { fontSize: 34, lineHeight: 38, fontWeight: '800', letterSpacing: -1, fontVariant: ['tabular-nums'], color: color.text },
}));
