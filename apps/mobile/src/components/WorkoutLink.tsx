import { Pressable, StyleSheet, Text } from 'react-native';
import type { MyWorkout } from '@/lib/api';
import { theme } from '@/lib/theme';

/** Today's workout in short, above the day's classes. */
export function WorkoutLink({ workout, onPress }: { workout: MyWorkout; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityHint="Opens the workout" onPress={onPress} style={({ pressed }) => [styles.card, pressed && styles.pressed]}>
      <Text style={styles.label}>Today’s workout · {workout.program.name}</Text>
      <Text style={styles.title}>{workout.title}</Text>
      {workout.parts.length ? <Text style={styles.label}>{workout.parts.map((p) => p.title).join(' · ')}</Text> : null}
    </Pressable>
  );
}

const { color, radius, space, font } = theme;
const styles = StyleSheet.create({
  card: { backgroundColor: color.surface, borderColor: color.brandInk, borderWidth: 1, borderRadius: radius.md, padding: space.lg, gap: 2 },
  pressed: { opacity: 0.75 },
  label: { fontSize: font.size.sm, color: color.textMuted },
  title: { fontSize: font.size.md, fontWeight: '700', color: color.text },
});
