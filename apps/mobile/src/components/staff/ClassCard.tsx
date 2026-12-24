import { useRouter } from 'expo-router';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Badge } from '@/components/ui';
import type { CoachClass, StaffClass } from '@/lib/api';
import { timeRangeIn } from '@/lib/format';
import { useStaff } from '@/lib/staff';
import { coachLine } from '@/lib/staffClasses';
import { theme } from '@/lib/theme';

/** A class in a list of a day's classes, at the time on the wall where it takes place. */
export function ClassCard({ session: s }: { session: StaffClass | CoachClass }) {
  const { placeOf, userId } = useStaff();
  const router = useRouter();
  const canceled = s.status === 'canceled';
  const when = timeRangeIn(s, s.timezone);
  const where = [placeOf(s.locationId), coachLine(s.coaches)].filter(Boolean).join(' · ');
  const assisting = s.coaches.some((c) => c.userId === userId && c.role === 'assistant');
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[s.name, when, where, canceled ? 'canceled' : `${s.bookedCount} of ${s.capacity} booked`].join(', ')}
      accessibilityHint="Opens the class"
      onPress={() => router.push({ pathname: '/staff/class/[sessionId]', params: { sessionId: s.id } })}
      style={({ pressed }) => [styles.card, pressed && styles.pressed]}
    >
      <View style={styles.main}>
        <Text style={[styles.name, canceled && styles.canceled]}>{s.name}</Text>
        <Text style={styles.when}>{when}</Text>
        <Text style={styles.where}>{where}</Text>
        {canceled || assisting || s.cover ? (
          <View style={styles.badges}>
            {canceled ? <Badge label="Canceled" tone="danger" /> : null}
            {assisting ? <Badge label="Assisting" /> : null}
            {s.cover ? <Badge label="Looking for cover" tone="brand" /> : null}
          </View>
        ) : null}
      </View>
      {canceled ? null : (
        <View style={styles.count}>
          <Text style={styles.name}>
            {s.bookedCount} / {s.capacity}
          </Text>
          <Text style={styles.where}>{s.waitlistCount > 0 ? `${s.waitlistCount} waiting` : 'booked'}</Text>
        </View>
      )}
    </Pressable>
  );
}

const { color, radius, space, font } = theme;
const styles = StyleSheet.create({
  card: {
    minHeight: 64,
    backgroundColor: color.surface,
    borderColor: color.border,
    borderWidth: 1,
    borderRadius: radius.md,
    padding: space.lg,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
  },
  pressed: { opacity: 0.75 },
  main: { flex: 1, gap: 2 },
  name: { fontSize: font.size.md, fontWeight: '600', color: color.text },
  canceled: { textDecorationLine: 'line-through', color: color.textMuted },
  when: { fontSize: font.size.md, color: color.text },
  where: { fontSize: font.size.sm, color: color.textMuted },
  badges: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, marginTop: space.xs },
  count: { alignItems: 'flex-end' },
});
