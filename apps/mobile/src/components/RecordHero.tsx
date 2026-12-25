import { StyleSheet, Text, View } from 'react-native';
import { Muted } from '@/components/ui';
import { theme } from '@/lib/theme';

/** The top of a record's history: what it is, the best so far in large type, and where that comes from. */
export function RecordHero({ name, best, detail }: { name: string; best: string; detail: string }) {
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

const { color } = theme;
const styles = StyleSheet.create({
  title: { ...theme.type.heading, color: color.text },
  hero: { fontSize: 34, lineHeight: 38, fontWeight: '800', letterSpacing: -1, fontVariant: ['tabular-nums'], color: color.text },
});
