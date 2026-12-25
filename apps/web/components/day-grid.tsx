'use client';

import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { formatLocalTime, formatTime, timeKey } from '@/lib/format';

export interface GridColumn {
  key: string;
  label: string;
  note?: string;
  /** The column of the day that is today: it shows where the time is now. */
  today?: boolean;
}
export interface GridEntry {
  id: string;
  column: string;
  startsAt: string;
  endsAt: string;
  title: string;
  detail?: string;
  tone: 'appointment' | 'class' | 'done' | 'problem';
  /** Can be dragged to another time or column. */
  movable: boolean;
  onOpen: () => void;
}

const HOUR_PX = 52;
/** Everything lands on a quarter of an hour. */
const STEP = 15;

const tones: Record<GridEntry['tone'], string> = {
  appointment: 'border-brand bg-[color-mix(in_srgb,var(--oj-brand)_14%,var(--oj-surface))] hover:bg-[color-mix(in_srgb,var(--oj-brand)_22%,var(--oj-surface))]',
  class: 'border-border-strong bg-[color-mix(in_srgb,var(--oj-text)_7%,var(--oj-surface))] text-muted hover:text-text',
  done: 'border-success bg-[color-mix(in_srgb,var(--oj-success)_14%,var(--oj-surface))] hover:bg-[color-mix(in_srgb,var(--oj-success)_22%,var(--oj-surface))]',
  problem: 'border-danger bg-[color-mix(in_srgb,var(--oj-danger)_14%,var(--oj-surface))] hover:bg-[color-mix(in_srgb,var(--oj-danger)_22%,var(--oj-surface))]',
};

/** What the colors of the entries stand for, in the order of the list above. */
export const GRID_LEGEND: Array<[GridEntry['tone'], string]> = [
  ['appointment', 'Booked'],
  ['done', 'Done'],
  ['problem', 'Needs a look'],
  ['class', 'Class'],
];
export const gridSwatch = (tone: GridEntry['tone']) => `border-l-4 ${tones[tone].split(' ').filter((c) => !c.startsWith('hover:')).join(' ')}`;

const minutesOf = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number) as [number, number];
  return h * 60 + m;
};
const clock = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high);

/** Things that overlap stand side by side. */
function lanes(entries: Array<{ top: number; bottom: number }>): Array<{ lane: number; of: number }> {
  const placed = entries.map(() => ({ lane: 0, of: 1 }));
  let group: number[] = [];
  let ends: number[] = [];
  const close = () => {
    for (const i of group) placed[i]!.of = ends.length;
    group = [];
    ends = [];
  };
  for (const i of entries.map((_, index) => index).sort((a, b) => entries[a]!.top - entries[b]!.top)) {
    const { top, bottom } = entries[i]!;
    if (ends.length > 0 && ends.every((end) => end <= top)) close();
    const free = ends.findIndex((end) => end <= top);
    const lane = free === -1 ? ends.length : free;
    ends[lane] = bottom;
    placed[i]!.lane = lane;
    group.push(i);
  }
  close();
  return placed;
}

type Drag =
  | { kind: 'new'; column: string; from: number; to: number }
  | { kind: 'move'; entry: GridEntry; column: string; from: number; minutes: number; grabbedAt: number; x: number; y: number; moving: boolean };

/**
 * Hours down, coaches or days across. With a mouse, drawing on free space books
 * and dragging an entry moves it; a touch scrolls, and a tap books or opens.
 * Everything a drag does can also be done from the dialog an entry opens.
 */
export function DayGrid({
  columns,
  entries,
  timezone,
  onCreate,
  onMove,
}: {
  columns: GridColumn[];
  entries: GridEntry[];
  timezone: string;
  /** `minutes` is how long a stretch was drawn, if any. */
  onCreate?: (column: string, time: string, minutes?: number) => void;
  onMove: (entry: GridEntry, column: string, time: string) => void;
}) {
  const refs = useRef(new Map<string, HTMLDivElement>());
  const [drag, setDrag] = useState<Drag>();
  const dragged = useRef(false);

  const placed = entries.map((entry) => {
    const from = minutesOf(timeKey(entry.startsAt, timezone));
    const minutes = (new Date(entry.endsAt).getTime() - new Date(entry.startsAt).getTime()) / 60_000;
    return { entry, from, to: Math.min(from + minutes, 24 * 60), minutes };
  });
  const first = Math.floor(Math.min(7 * 60, ...placed.map((p) => p.from)) / 60);
  const last = Math.ceil(Math.max(20 * 60, ...placed.map((p) => p.to)) / 60);
  const px = (minutes: number) => ((minutes - first * 60) / 60) * HOUR_PX;

  const minuteAt = (y: number) => {
    const box = refs.current.values().next().value!.getBoundingClientRect();
    return first * 60 + ((y - box.top) / HOUR_PX) * 60;
  };
  const snap = (minutes: number) => clamp(Math.floor(minutes / STEP) * STEP, first * 60, last * 60 - STEP);
  const columnAt = (x: number, fallback: string) => {
    for (const [key, element] of refs.current) {
      const box = element.getBoundingClientRect();
      if (x >= box.left && x < box.right) return key;
    }
    return fallback;
  };

  useEffect(() => {
    if (!drag) return;
    const move = (event: PointerEvent) => {
      if (drag.kind === 'new') return setDrag({ ...drag, to: snap(minuteAt(event.clientY)) + STEP });
      // A hand that shakes while clicking is not dragging.
      if (!drag.moving && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 5) return;
      dragged.current = true;
      const from = clamp(Math.round((minuteAt(event.clientY) - drag.grabbedAt) / STEP) * STEP, first * 60, Math.max(first * 60, last * 60 - drag.minutes));
      setDrag({ ...drag, moving: true, column: columnAt(event.clientX, drag.column), from });
    };
    const drop = () => {
      setDrag(undefined);
      if (drag.kind === 'new') {
        const minutes = drag.to - drag.from;
        onCreate?.(drag.column, clock(drag.from), minutes > STEP ? minutes : undefined);
      } else if (drag.moving) {
        const was = placed.find((p) => p.entry.id === drag.entry.id);
        if (was && (was.from !== drag.from || was.entry.column !== drag.column)) onMove(drag.entry, drag.column, clock(drag.from));
      }
    };
    const stop = () => setDrag(undefined);
    const key = (event: KeyboardEvent) => event.key === 'Escape' && stop();
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', drop);
    window.addEventListener('pointercancel', stop);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', drop);
      window.removeEventListener('pointercancel', stop);
      window.removeEventListener('keydown', key);
    };
  });

  const press = (event: ReactPointerEvent, column: string) => {
    if (event.pointerType !== 'mouse' || event.button !== 0 || !onCreate || event.target !== event.currentTarget) return;
    event.preventDefault();
    const from = snap(minuteAt(event.clientY));
    setDrag({ kind: 'new', column, from, to: from + STEP });
  };
  const grab = (event: ReactPointerEvent, entry: GridEntry, from: number, minutes: number) => {
    dragged.current = false;
    if (event.pointerType !== 'mouse' || event.button !== 0 || !entry.movable) return;
    event.preventDefault();
    setDrag({ kind: 'move', entry, column: entry.column, from, minutes, grabbedAt: minuteAt(event.clientY) - from, x: event.clientX, y: event.clientY, moving: false });
  };

  const ghost = drag && (drag.kind === 'new' ? { column: drag.column, from: drag.from, to: Math.max(drag.to, drag.from + STEP) } : drag.moving ? { column: drag.column, from: drag.from, to: drag.from + drag.minutes } : undefined);
  // One day among others is set apart; when every column is today there is nothing to set apart.
  const marksToday = columns.some((c) => !c.today);
  const hours = Array.from({ length: last - first }, (_, i) => first + i);
  // Where the time is now, for the column of today. It moves on with the minutes.
  const [now, setNow] = useState<number>();
  useEffect(() => {
    const read = () => setNow(minutesOf(timeKey(new Date().toISOString(), timezone)));
    read();
    const timer = window.setInterval(read, 60_000);
    return () => window.clearInterval(timer);
  }, [timezone]);
  const nowShown = now !== undefined && now >= first * 60 && now <= last * 60 ? now : undefined;

  return (
    <div className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
      <div className="flex" style={{ minWidth: `${3.5 + columns.length * (columns.length > 1 ? 7 : 0)}rem` }}>
        <div className="w-14 shrink-0">
          <div className="h-12" />
          <div className="relative" style={{ height: hours.length * HOUR_PX }}>
            {hours.map((h) => (
              <span key={h} className="tabular absolute right-2 -translate-y-1/2 text-xs whitespace-nowrap text-muted" style={{ top: (h - first) * HOUR_PX }}>
                {h === first ? '' : formatLocalTime(`${h}:00`).replace(':00', '')}
              </span>
            ))}
          </div>
        </div>
        {columns.map((column) => {
          const own = placed.filter((p) => p.entry.column === column.key);
          const side = lanes(own.map((p) => ({ top: p.from, bottom: p.to })));
          return (
            <section key={column.key} aria-label={column.label} className="min-w-0 flex-1 border-l border-border">
              <h3
                className={`flex h-12 flex-col justify-center border-b px-1 text-center text-sm leading-tight font-semibold ${
                  column.today && marksToday ? 'border-b-2 border-accent' : 'border-border-strong'
                }`}
              >
                <span className="truncate">{column.label}</span>
                {column.note && <span className={`text-xs ${column.today && marksToday ? 'font-semibold text-text' : 'font-normal text-muted'}`}>{column.note}</span>}
              </h3>
              {/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- the Book button above does the same with a keyboard */}
              <div
                ref={(element) => {
                  if (element) refs.current.set(column.key, element);
                  else refs.current.delete(column.key);
                }}
                data-testid={`grid-${column.key}`}
                className={`relative ${onCreate ? 'cursor-pointer' : ''} ${column.today && marksToday ? 'bg-accent/[0.06]' : ''}`}
                style={{
                  height: hours.length * HOUR_PX,
                  backgroundImage: 'linear-gradient(to bottom, var(--oj-border) 1px, transparent 1px)',
                  backgroundSize: `100% ${HOUR_PX}px`,
                }}
                onPointerDown={(event) => press(event, column.key)}
                onClick={(event) => {
                  // A mouse has already done this on letting go.
                  if ((event.nativeEvent as PointerEvent).pointerType === 'mouse' || event.target !== event.currentTarget) return;
                  onCreate?.(column.key, clock(snap(minuteAt(event.clientY))));
                }}
              >
                {own.map(({ entry, from, to, minutes }, i) => {
                  const { lane, of } = side[i]!;
                  const lifted = drag?.kind === 'move' && drag.moving && drag.entry.id === entry.id;
                  return (
                    <button
                      key={entry.id}
                      type="button"
                      onPointerDown={(event) => grab(event, entry, from, minutes)}
                      onClick={() => {
                        if (!dragged.current) entry.onOpen();
                        dragged.current = false;
                      }}
                      className={`absolute overflow-hidden rounded-[5px] border-l-4 px-1.5 py-0.5 text-left text-xs leading-tight transition-colors select-none focus-visible:z-10 ${tones[entry.tone]} ${
                        entry.movable ? 'cursor-grab' : ''
                      } ${lifted ? 'opacity-40' : ''}`}
                      style={{ top: px(from) + 1, height: Math.max(px(to) - px(from) - 2, 18), left: `calc(${(lane / of) * 100}% + 2px)`, width: `calc(${100 / of}% - 4px)` }}
                    >
                      <span className="block truncate font-semibold">{entry.title}</span>
                      <span className="tabular block truncate opacity-80">
                        {formatTime(entry.startsAt, timezone)}
                        {entry.detail && ` · ${entry.detail}`}
                      </span>
                    </button>
                  );
                })}
                {column.today && nowShown !== undefined && (
                  <div aria-hidden className="pointer-events-none absolute inset-x-0 z-[5] h-0.5 -translate-y-1/2 bg-accent" style={{ top: px(nowShown) }}>
                    <span className="absolute top-1/2 -left-1 h-2 w-2 -translate-y-1/2 rounded-full bg-accent" />
                  </div>
                )}
                {ghost?.column === column.key && (
                  <div
                    aria-hidden
                    className="pointer-events-none absolute inset-x-0.5 z-10 rounded border-2 border-dashed border-brand bg-brand/10 px-1.5 text-xs font-semibold text-brand"
                    style={{ top: px(ghost.from), height: Math.max(px(ghost.to) - px(ghost.from), 16) }}
                  >
                    {formatLocalTime(clock(ghost.from))}
                  </div>
                )}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
