'use client';

import { useEffect, useMemo, useState } from 'react';
import type { ApiResult, AppointmentSlot, PublicAppointmentType } from '@/lib/api';
import { addDays, dayKey, formatCalendarDate, formatDayTimeRange, formatTime, todayIn, zoneNote, zonedToInstant } from '@/lib/format';
import { useLoad } from '@/lib/hooks';
import { Button, ErrorNote, Loading, Select } from '@/app/ui';

export interface SlotQuery {
  from: string;
  to: string;
  coachUserId?: string;
  locationId?: string;
}

const PAGE_DAYS = 7;

/**
 * Free times of one type of appointment, a week at a time, in the time zone of
 * the place. `read` asks the API; `reads` changes when it would answer otherwise.
 */
export function SlotPicker({
  type,
  read,
  reads,
  value,
  onChange,
  coachUserId: startCoach = '',
}: {
  type: Pick<PublicAppointmentType, 'coaches' | 'locations' | 'bookingHorizonDays' | 'capacity'>;
  read: (query: SlotQuery) => Promise<ApiResult<AppointmentSlot[]>>;
  reads: string;
  value: AppointmentSlot | undefined;
  onChange: (slot: AppointmentSlot | undefined) => void;
  coachUserId?: string;
}) {
  const [coachId, setCoachId] = useState(startCoach);
  const [locationId, setLocationId] = useState(type.locations[0]?.id ?? '');
  const place = type.locations.find((l) => l.id === locationId);
  const zone = place?.timezone;
  const [page, setPage] = useState(0);
  const start = addDays(todayIn(zone), page * PAGE_DAYS);
  const lastPage = Math.floor(type.bookingHorizonDays / PAGE_DAYS);
  const query = useMemo<SlotQuery | undefined>(
    () =>
      zone
        ? {
            from: zonedToInstant(start, '00:00', zone).toISOString(),
            to: zonedToInstant(addDays(start, PAGE_DAYS), '00:00', zone).toISOString(),
            locationId,
            ...(coachId ? { coachUserId: coachId } : {}),
          }
        : undefined,
    [start, zone, locationId, coachId],
  );
  const slots = useLoad<AppointmentSlot[]>(query ? () => read(query) : null, [reads, query]);
  const elsewhere = query && zoneNote(query.from, zone);
  const nameOf = (id: string) => type.coaches.find((c) => c.userId === id)?.name ?? 'Coach';

  const days = byDayAndTime(slots.data ?? [], zone);
  const alternatives = value ? (slots.data ?? []).filter((s) => s.startsAt === value.startsAt) : [];

  // A choice that is no longer on the page, or was taken meanwhile, must not be sent.
  useEffect(() => {
    if (value && slots.data && !slots.loading && !slots.data.some((s) => s.startsAt === value.startsAt && s.coachUserId === value.coachUserId)) onChange(undefined);
  }, [slots.data, slots.loading, value, onChange]);

  if (type.coaches.length === 0 || !place) return <p className="text-sm text-muted">No times are open for this yet. Ask at the front desk.</p>;

  return (
    <div className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        {type.coaches.length > 1 && (
          <Select label="With" value={coachId} onChange={(event) => (setCoachId(event.target.value), setPage(0))}>
            <option value="">Any coach</option>
            {type.coaches.map((c) => (
              <option key={c.userId} value={c.userId}>
                {c.name}
              </option>
            ))}
          </Select>
        )}
        {type.locations.length > 1 && (
          <Select label="Where" value={locationId} onChange={(event) => (setLocationId(event.target.value), setPage(0))}>
            {type.locations.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </Select>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-medium">
          {formatCalendarDate(start)} to {formatCalendarDate(addDays(start, PAGE_DAYS - 1))}
        </p>
        <span className="flex gap-2">
          <Button small variant="secondary" disabled={page === 0} onClick={() => setPage(page - 1)}>
            Earlier
          </Button>
          <Button small variant="secondary" disabled={page >= lastPage} onClick={() => setPage(page + 1)}>
            Later
          </Button>
        </span>
      </div>
      <ErrorNote>{slots.error}</ErrorNote>
      {!slots.data && !slots.error && <Loading label="Looking for free times…" />}
      {slots.data && days.size === 0 && <p className="text-sm text-muted">Nothing is free in these days.{page < lastPage && ' Look at later ones.'}</p>}
      <div className="space-y-3">
        {[...days].map(([day, times]) => (
          <section key={day} aria-label={formatCalendarDate(day)}>
            <h3 className="mb-1.5 text-sm font-semibold">{formatCalendarDate(day)}</h3>
            <div className="flex flex-wrap gap-2">
              {[...times].map(([startsAt, free]) => (
                <TimeButton key={startsAt} startsAt={startsAt} free={free} chosen={value?.startsAt === startsAt} zone={zone} showSeats={type.capacity > 1} onPick={onChange} />
              ))}
            </div>
          </section>
        ))}
      </div>
      <p className="text-xs text-muted">
        Times are at {place.name}
        {elsewhere && ` (${elsewhere.trim()})`}.
      </p>
      {value && <ChosenSlot value={value} alternatives={alternatives} zone={zone} placeName={place.name} nameOf={nameOf} onChange={onChange} />}
    </div>
  );
}

/** One button per time; who is free then is chosen afterwards. */
function byDayAndTime(slots: AppointmentSlot[], zone: string | undefined) {
  const days = new Map<string, Map<string, AppointmentSlot[]>>();
  for (const slot of slots) {
    const day = dayKey(slot.startsAt, zone);
    const times = days.get(day) ?? new Map<string, AppointmentSlot[]>();
    times.set(slot.startsAt, [...(times.get(slot.startsAt) ?? []), slot]);
    days.set(day, times);
  }
  return days;
}

function TimeButton({
  startsAt,
  free,
  chosen,
  zone,
  showSeats,
  onPick,
}: {
  startsAt: string;
  /** Everyone free at this time. */
  free: AppointmentSlot[];
  chosen: boolean;
  zone: string | undefined;
  /** Say how many places are left: for appointments more than one person can join. */
  showSeats: boolean;
  onPick: (slot: AppointmentSlot | undefined) => void;
}) {
  const seats = Math.max(...free.map((s) => s.seatsLeft));
  return (
    <button
      type="button"
      aria-pressed={chosen}
      onClick={() => onPick(free[0])}
      className={`min-w-20 rounded-md border px-3 py-2 text-center text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-ink ${
        chosen ? 'border-brand-ink bg-brand text-brand-text' : 'border-border bg-surface hover:border-brand-ink'
      }`}
    >
      {formatTime(startsAt, zone)}
      {showSeats && <span className={`block text-xs font-normal ${chosen ? '' : 'text-muted'}`}>{seats === 1 ? '1 place' : `${seats} places`}</span>}
    </button>
  );
}

/** The time picked, and who else is free then. */
function ChosenSlot({
  value,
  alternatives,
  zone,
  placeName,
  nameOf,
  onChange,
}: {
  value: AppointmentSlot;
  alternatives: AppointmentSlot[];
  zone: string | undefined;
  placeName: string;
  nameOf: (coachUserId: string) => string;
  onChange: (slot: AppointmentSlot | undefined) => void;
}) {
  return (
    <div className="space-y-3 rounded-lg border border-border bg-background p-3 text-sm">
      <p>
        <span className="font-medium">
          {formatDayTimeRange(value, zone)}
        </span>{' '}
        with {nameOf(value.coachUserId)}, {placeName}
      </p>
      {alternatives.length > 1 && (
        <Select
          label="Coach at this time"
          value={value.coachUserId}
          onChange={(event) => onChange(alternatives.find((s) => s.coachUserId === event.target.value))}
        >
          {alternatives.map((s) => (
            <option key={s.coachUserId} value={s.coachUserId}>
              {nameOf(s.coachUserId)}
            </option>
          ))}
        </Select>
      )}
    </div>
  );
}
