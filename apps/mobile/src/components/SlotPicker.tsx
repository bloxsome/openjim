import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { Segments } from '@/components/Segments';
import { Button, Empty, ErrorNotice, Muted, SectionTitle } from '@/components/ui';
import { unwrap, type AppointmentSlot, type AppointmentType } from '@/lib/api';
import { calendarLong, calendarShort, dayIn, timeIn } from '@/lib/format';
import { useGym } from '@/lib/gym';
import { useSession } from '@/lib/session';
import { spoken } from '@/lib/spoken';
import { makeStyles } from '@/lib/theme';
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
  const styles = useStyles();
  const [coachId, setCoachId] = useState(coachUserId ?? ANY);
  const [locationId, setLocationId] = useState(type.locations[0]?.id ?? '');
  const [page, setPage] = useState(0);
  const [day, setDay] = useState<string | null>(null);
  const place = type.locations.find((l) => l.id === locationId);
  const lastPage = Math.max(0, Math.ceil(type.bookingHorizonDays / WINDOW_DAYS) - 1);

  const query = useFreeSlots({ typeId: type.id, coachId, locationId, page, moving }, tick);

  if (!place || type.coaches.length === 0) return <Empty title="No times are open for this yet">Ask at the front desk.</Empty>;
  const zone = place.timezone;
  const days = byDayAndTime(query.data ?? [], zone);
  const chosenDay = day !== null && days.has(day) ? day : [...days.keys()][0];
  const times = (chosenDay ? days.get(chosenDay) : undefined) ?? new Map<string, AppointmentSlot[]>();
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
          {[...times].map(([startsAt, slots]) => (
            <Time
              key={startsAt}
              time={timeIn(startsAt, zone)}
              places={type.capacity > 1 ? Math.max(...slots.map((s) => s.seatsLeft)) : null}
              selected={value?.startsAt === startsAt}
              onPress={() => onChange(slots[0]!)}
            />
          ))}
        </View>
      ) : null}
      {value && free.length > 1 ? (
        <Segments label="Coach at this time" options={free.map((s) => ({ id: s.coachUserId, name: nameOf(s.coachUserId) }))} value={value.coachUserId} onChange={(id) => onChange(free.find((s) => s.coachUserId === id) ?? null)} />
      ) : null}
      <Pages page={page} last={lastPage} onTurn={turn} />
    </View>
  );
}

/** The free times of one page of days, asked for again when anything in `wanted` or `tick` changes. */
function useFreeSlots(wanted: { typeId: string; coachId: string; locationId: string; page: number; moving: string | undefined }, tick: number) {
  const { api } = useSession();
  const { orgId } = useGym();
  const { typeId, coachId, locationId, page, moving } = wanted;
  return useQuery(`slots:${typeId}:${coachId}:${locationId}:${page}:${tick}`, () => {
    const from = Date.now() + page * WINDOW_DAYS * DAY_MS;
    return unwrap(
      api.GET('/v1/my/orgs/{orgId}/appointment-types/{typeId}/slots', {
        params: {
          path: { orgId, typeId },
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
}

/** The free slots by calendar day in the zone, then by start. Two coaches can be free at one time; it is then offered once, and the coach chosen below. */
function byDayAndTime(slots: AppointmentSlot[], zone: string): Map<string, Map<string, AppointmentSlot[]>> {
  const days = new Map<string, Map<string, AppointmentSlot[]>>();
  for (const slot of slots) {
    const key = dayIn(slot.startsAt, zone);
    const times = days.get(key) ?? new Map<string, AppointmentSlot[]>();
    times.set(slot.startsAt, [...(times.get(slot.startsAt) ?? []), slot]);
    days.set(key, times);
  }
  return days;
}

/** One time of the chosen day. `places` is how many are left, or null where there is only ever one. */
function Time({ time, places, selected, onPress }: { time: string; places: number | null; selected: boolean; onPress: () => void }) {
  const styles = useStyles();
  const left = places === null ? null : places === 1 ? '1 place' : `${places} places`;
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityLabel={spoken(time, left)}
      accessibilityState={{ selected, checked: selected }}
      aria-checked={selected}
      onPress={onPress}
      style={({ pressed }) => [styles.time, selected && styles.selected, pressed && styles.pressed]}
    >
      <Text style={[styles.timeText, selected && styles.selectedText]}>{time}</Text>
      {left ? <Text style={[styles.left, selected && styles.selectedText]}>{left}</Text> : null}
    </Pressable>
  );
}

/** To the days before and after those shown, where the booking horizon reaches past one page. */
function Pages({ page, last, onTurn }: { page: number; last: number; onTurn: (to: number) => void }) {
  const styles = useStyles();
  if (last === 0) return null;
  return (
    <View style={styles.pages}>
      <Button label="Earlier days" variant="link" disabled={page === 0} onPress={() => onTurn(page - 1)} />
      <Button label="Later days" variant="link" disabled={page >= last} onPress={() => onTurn(page + 1)} />
    </View>
  );
}

const useStyles = makeStyles(({ color, radius, space, font }) => ({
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
}));
