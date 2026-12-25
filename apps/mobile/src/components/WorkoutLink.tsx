import { Pressable, StyleSheet, Text } from 'react-native';
import type { MyWorkout } from '@/lib/api';
import { theme } from '@/lib/theme';
import { tint } from './ui';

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

const { color, radius, space, type } = theme;
const styles = StyleSheet.create({
  // Not one of the day's classes: a wash of the brand color sets it apart from the list below.
  card: { minHeight: theme.touch, backgroundColor: tint(color.brand, '12'), borderColor: tint(color.brand, '55'), borderWidth: 1, borderRadius: radius.lg, paddingHorizontal: space.lg, paddingVertical: space.md, gap: 2 },
  pressed: { opacity: 0.7 },
  label: { ...type.small, color: color.textMuted },
  title: { ...type.heading, color: color.text },
});
