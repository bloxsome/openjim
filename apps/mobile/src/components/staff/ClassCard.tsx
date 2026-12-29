import { useRouter } from 'expo-router';
import { Pressable, Text, View } from 'react-native';
import { Badge, Capacity, capacityLabel, useSurfaceStyles, useTextStyles } from '@/components/ui';
import type { CoachClass, StaffClass } from '@/lib/api';
import { timeRangeIn } from '@/lib/format';
import { spoken } from '@/lib/spoken';
import { useStaff } from '@/lib/staff';
import { coachLine } from '@/lib/staffClasses';
import { makeStyles } from '@/lib/theme';

/** A class in a list of a day's classes, at the time on the wall where it takes place. */
export function ClassCard({ session: s }: { session: StaffClass | CoachClass }) {
  const styles = useStyles();
  const text = useTextStyles();
  const surface = useSurfaceStyles();
  const { placeOf, userId } = useStaff();
  const router = useRouter();
  const canceled = s.status === 'canceled';
  const when = timeRangeIn(s, s.timezone);
  const where = [placeOf(s.locationId), coachLine(s.coaches)].filter(Boolean).join(' · ');
  const assisting = s.coaches.some((c) => c.userId === userId && c.role === 'assistant');
  const waiting = !canceled && s.waitlistCount > 0 && s.bookedCount < s.capacity && `${s.waitlistCount} waiting`;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={spoken(
        s.name,
        when,
        where,
        !canceled && capacityLabel({ booked: s.bookedCount, capacity: s.capacity, waitlist: s.waitlistCount }),
        waiting,
        canceled && 'Canceled',
        assisting && 'Assisting',
        s.cover && 'Looking for cover',
        !canceled && `${s.bookedCount} of ${s.capacity} booked`,
      )}
      accessibilityHint="Opens the class"
      onPress={() => router.push({ pathname: '/staff/class/[sessionId]', params: { sessionId: s.id } })}
      style={({ pressed }) => [surface.item, pressed && surface.pressed]}
    >
      <View style={styles.main}>
        <Text style={[text.heading, canceled && styles.canceled]}>{s.name}</Text>
        <Text style={styles.when}>{when}</Text>
        {where ? <Text style={text.muted}>{where}</Text> : null}
        {canceled ? null : <Capacity booked={s.bookedCount} capacity={s.capacity} waitlist={s.waitlistCount} style={styles.capacity} />}
        {waiting ? <Text style={text.muted}>{waiting}</Text> : null}
        {canceled || assisting || s.cover ? (
          <View style={styles.badges}>
            {canceled ? <Badge label="Canceled" tone="danger" /> : null}
            {assisting ? <Badge label="Assisting" /> : null}
            {s.cover ? <Badge label="Looking for cover" tone="brand" /> : null}
          </View>
        ) : null}
      </View>
    </Pressable>
  );
}

const useStyles = makeStyles(({ color, space, type }) => ({
  main: { flex: 1, gap: 2 },
  canceled: { textDecorationLine: 'line-through', color: color.textMuted },
  when: { ...type.body, ...type.figures, color: color.text },
  capacity: { marginTop: space.xs },
  badges: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, marginTop: space.xs },
}));
