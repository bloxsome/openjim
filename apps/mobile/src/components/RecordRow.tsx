import { Pressable, Text, View } from 'react-native';
import { Muted } from '@/components/ui';
import { spoken } from '@/lib/spoken';
import { makeStyles } from '@/lib/theme';

/** A name with its best on the right, which opens the history behind it. */
export function RecordRow({ name, value, detail, onPress }: { name: string; value: string; detail: string; onPress: () => void }) {
  const styles = useStyles();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={spoken(name, value, detail)}
      accessibilityHint="Opens the history"
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && styles.pressed]}
    >
      <Text style={styles.name}>{name}</Text>
      <View style={styles.side}>
        <Text style={styles.value}>{value}</Text>
        <Muted>{detail}</Muted>
      </View>
    </Pressable>
  );
}

const useStyles = makeStyles(({ color, radius, space, font }) => ({
  row: {
    minHeight: 60,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    backgroundColor: color.surface,
    borderColor: color.border,
    borderWidth: 1,
    borderRadius: radius.lg,
    paddingHorizontal: space.lg,
    paddingVertical: space.sm,
  },
  pressed: { opacity: 0.75 },
  name: { flex: 1, fontSize: font.size.md, fontWeight: '600', color: color.text },
  side: { alignItems: 'flex-end' },
  value: { fontSize: font.size.md, fontWeight: '700', color: color.text },
}));
