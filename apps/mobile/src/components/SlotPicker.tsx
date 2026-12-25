import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Segments } from '@/components/Segments';
import { Button, Empty, ErrorNotice, Muted, SectionTitle } from '@/components/ui';
import { unwrap, type AppointmentSlot, type AppointmentType } from '@/lib/api';
import { calendarLong, calendarShort, dayIn, timeIn } from '@/lib/format';
import { useGym } from '@/lib/gym';
import { useSession } from '@/lib/session';
import { theme } from '@/lib/theme';
import { useQuery } from '@/lib/useQuery';

const DAY_MS = 86_400_000;
/** The API answers for at most 31 days at once. */
const WINDOW_DAYS = 14;
const ANY = 'any';

interface Props {
  type: Pick<AppointmentType, 'id' | 'coaches' | 'locations' | 'bookingHorizonDays' | 'capacity'>;
  /** My booking that is being moved. */
  moving?: string;
  coachUserId?: string;
  value: AppointmentSlot | null;
  onChange: (slot: AppointmentSlot | null) => void;
  /** Changes when the free times have to be asked for again. */
  tick: number;
}

/** With whom, which day, what time: the free times of one type of appointment. */
export function SlotPicker({ type, moving, coachUserId, value, onChange, tick }: Props) {
  const { api } = useSession();
  const { orgId } = useGym();
  const [coachId, setCoachId] = useState(coachUserId ?? ANY);
  const [locationId, setLocationId] = useState(type.locations[0]?.id ?? '');
  const [page, setPage] = useState(0);
  const [day, setDay] = useState<string | null>(null);
  const place = type.locations.find((l) => l.id === locationId);
  const lastPage = Math.max(0, Math.ceil(type.bookingHorizonDays / WINDOW_DAYS) - 1);

  const query = useQuery(`slots:${type.id}:${coachId}:${locationId}:${page}:${tick}`, () => {
    const from = Date.now() + page * WINDOW_DAYS * DAY_MS;
    return unwrap(
      api.GET('/v1/my/orgs/{orgId}/appointment-types/{typeId}/slots', {
        params: {
          path: { orgId, typeId: type.id },
          query: {
            from: new Date(from).toISOString(),
            to: new Date(from + WINDOW_DAYS * DAY_MS).toISOString(),
            locationId,
            ...(coachId === ANY ? {} : { coachUserId: coachId }),
            ...(moving ? { moving } : {}),
          },
        },
      }),
    );
  });

  if (!place || type.coaches.length === 0) return <Empty title="No times are open for this yet">Ask at the front desk.</Empty>;
  const zone = place.timezone;
  // Two coaches can be free at one time; it is then offered once, and the coach chosen below.
  const days = new Map<string, Map<string, AppointmentSlot[]>>();
  for (const slot of query.data ?? []) {
    const key = dayIn(slot.startsAt, zone);
    const times = days.get(key) ?? new Map<string, AppointmentSlot[]>();
    times.set(slot.startsAt, [...(times.get(slot.startsAt) ?? []), slot]);
    days.set(key, times);
  }
  const chosenDay = day !== null && days.has(day) ? day : [...days.keys()][0];
  const times = chosenDay ? days.get(chosenDay)! : new Map<string, AppointmentSlot[]>();
  const free = value ? (times.get(value.startsAt) ?? []) : [];
  const nameOf = (userId: string) => type.coaches.find((c) => c.userId === userId)?.name ?? 'Coach';
  const start = <T,>(set: (to: T) => void) => (to: T) => {
    set(to);
    onChange(null);
  };
  const turn = start((to: number) => {
    setPage(to);
    setDay(null);
  });

  return (
    <View style={styles.all}>
      {type.locations.length > 1 ? <Segments label="Where" options={type.locations} value={locationId} onChange={start(setLocationId)} /> : null}
      {type.coaches.length > 1 ? (
        <>
          <SectionTitle>With</SectionTitle>
          <Segments label="Coach" options={[{ id: ANY, name: 'Any coach' }, ...type.coaches.map((c) => ({ id: c.userId, name: c.name }))]} value={coachId} onChange={start(setCoachId)} />
        </>
      ) : null}
      <SectionTitle>When</SectionTitle>
      <ErrorNotice error={query.error} action={query.error ? <Button label="Try again" variant="secondary" onPress={() => void query.reload()} /> : undefined} />
      {query.loading ? <Muted>Looking for free times…</Muted> : null}
      {query.data && days.size === 0 ? <Empty title="Nothing is free in these days">{page < lastPage ? 'Look at later days.' : 'Try another coach, or ask at the front desk.'}</Empty> : null}
      {days.size > 0 ? <Segments label="Day" options={[...days.keys()].map((d) => ({ id: d, name: calendarShort(d) }))} value={chosenDay ?? null} onChange={start(setDay)} /> : null}
      {chosenDay ? (
        <View accessibilityRole="radiogroup" accessibilityLabel={calendarLong(chosenDay)} style={styles.times}>
          {[...times].map(([startsAt, slots]) => {
            const selected = value?.startsAt === startsAt;
            const left = Math.max(...slots.map((s) => s.seatsLeft));
            return (
              <Pressable
                key={startsAt}
                accessibilityRole="radio"
                accessibilityLabel={timeIn(startsAt, zone)}
                accessibilityState={{ selected, checked: selected }}
                aria-checked={selected}
                onPress={() => onChange(slots[0]!)}
                style={({ pressed }) => [styles.time, selected && styles.selected, pressed && styles.pressed]}
              >
                <Text style={[styles.timeText, selected && styles.selectedText]}>{timeIn(startsAt, zone)}</Text>
                {type.capacity > 1 ? <Text style={[styles.left, selected && styles.selectedText]}>{left === 1 ? '1 place' : `${left} places`}</Text> : null}
              </Pressable>
            );
          })}
        </View>
      ) : null}
      {value && free.length > 1 ? (
        <Segments label="Coach at this time" options={free.map((s) => ({ id: s.coachUserId, name: nameOf(s.coachUserId) }))} value={value.coachUserId} onChange={(id) => onChange(free.find((s) => s.coachUserId === id) ?? null)} />
      ) : null}
      {lastPage > 0 ? (
        <View style={styles.pages}>
          <Button label="Earlier days" variant="link" disabled={page === 0} onPress={() => turn(page - 1)} />
          <Button label="Later days" variant="link" disabled={page >= lastPage} onPress={() => turn(page + 1)} />
        </View>
      ) : null}
    </View>
  );
}

const { color, radius, space, font } = theme;
const styles = StyleSheet.create({
  all: { gap: space.md },
  times: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  time: {
    minWidth: 92,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: space.md,
    borderWidth: 1,
    borderColor: color.border,
    borderRadius: radius.md,
    backgroundColor: color.surface,
  },
  selected: { backgroundColor: color.brand, borderColor: color.brandInk },
  pressed: { opacity: 0.75 },
  timeText: { fontSize: font.size.md, fontWeight: '600', color: color.text },
  left: { fontSize: font.size.sm, color: color.textMuted },
  selectedText: { color: color.brandText },
  pages: { flexDirection: 'row', justifyContent: 'space-between' },
});
