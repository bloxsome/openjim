'use client';

import { axisTicks } from '@openjim/training';
import { useEffect, useRef, useState } from 'react';
import { formatBucket, formatTick, formatValue, ticksWithZero, type Bucket, type Column, type Row } from '@/lib/report';

const HEIGHT = 240;
const TOP = 24;
const BOTTOM = 28;
const RIGHT = 12;
const LABEL_WIDTH = 72;
const MAX_BAR = 24;
/**
 * Series colors. The first is the brand; the others are a fixed set that reads on the light and the dark surface alike
 * (the theme has no tokens for a fifth series).
 * In this order, checked to be told apart with color-blindness. Each also has its name in the legend, the tooltip and the table. */
const COLORS = ['var(--color-brand)', '#f47230', '#00b894', '#f2a600', '#ee7fac'];

interface Bar {
  color: string;
  from: number;
  to: number;
}

/** A bar from `from` to `to` (pixels) with the end away from the baseline rounded. */
function barPath(x: number, width: number, from: number, to: number): string {
  const r = Math.min(4, width / 2, Math.abs(to - from));
  const inward = to < from ? r : -r;
  return `M${x},${from}V${to + inward}Q${x},${to} ${x + r},${to}H${x + width - r}Q${x + width},${to} ${x + width},${to + inward}V${from}Z`;
}

/** Figures over time, as a line, as columns, or as columns stacked away from zero. The page also shows them as a table. */
export function TimeChart({
  title,
  chart,
  columns,
  rows,
  bucket,
  currency,
}: {
  title: string;
  chart: { type: 'line' | 'columns'; y: string[] } | { type: 'stacked'; y: string[]; down: string[] };
  columns: Column[];
  rows: Row[];
  bucket: Bucket;
  currency: string | null;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [active, setActive] = useState<number>();
  useEffect(() => {
    const element = box.current!;
    const observer = new ResizeObserver(() => setWidth(element.clientWidth));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const down = chart.type === 'stacked' ? chart.down : [];
  const series = [...chart.y, ...down].map((key, i) => ({ ...columns.find((c) => c.key === key)!, color: COLORS[i]!, sign: down.includes(key) ? -1 : 1 }));
  const unit = series[0]!.unit;
  const valueOf = (row: Row, key: string): number | null => (typeof row[key] === 'number' ? row[key] : null);
  const total = (row: Row, keys: string[]) => keys.reduce((n, key) => n + (valueOf(row, key) ?? 0), 0);

  const heights =
    chart.type === 'stacked' ? rows.flatMap((row) => [total(row, chart.y), -total(row, down)]) : rows.flatMap((row) => chart.y.map((key) => valueOf(row, key)).filter((v) => v !== null));
  const ticks = chart.type === 'line' && heights.length ? axisTicks(heights, 'number') : ticksWithZero(heights, unit === 'count');
  const labels = ticks.map((t) => formatTick(Math.abs(t) * (chart.type === 'stacked' ? 1 : Math.sign(t)), unit, currency));
  const left = Math.max(...labels.map((l) => l.length)) * 8 + 12;
  const slot = Math.max(0, width - left - RIGHT) / rows.length;
  const middle = (i: number) => left + (i + 0.5) * slot;
  const y = (value: number) => TOP + (1 - (value - ticks[0]!) / (ticks.at(-1)! - ticks[0]!)) * (HEIGHT - TOP - BOTTOM);
  const barWidth = Math.max(1, Math.min(MAX_BAR, slot - 2));

  const bars = (row: Row): Bar[] => {
    if (chart.type === 'line') return [];
    let [up, low] = [0, 0];
    return series.flatMap(({ key, color, sign }) => {
      const value = (valueOf(row, key) ?? 0) * sign;
      if (value === 0) return [];
      const from = value > 0 ? up : low;
      if (value > 0) up += value;
      else low += value;
      return [{ color, from, to: from + value }];
    });
  };
  /** Unbroken stretches of a line; a day without a value interrupts it. */
  const stretches = (key: string): number[][] => {
    const found: number[][] = [[]];
    rows.forEach((row, i) => (valueOf(row, key) === null ? found.push([]) : found.at(-1)!.push(i)));
    return found.filter((s) => s.length > 0);
  };

  const last = rows.length - 1;
  const every = Math.max(1, Math.ceil(LABEL_WIDTH / (slot || 1)));
  const shown = active === undefined ? undefined : Math.min(active, last);
  const at = (clientX: number) => Math.min(last, Math.max(0, Math.floor((clientX - box.current!.getBoundingClientRect().left - left) / slot)));
  const describe = (row: Row) => `${formatBucket(String(row.date), bucket)}: ${series.map((s) => `${s.label} ${formatValue(row[s.key], s.unit, currency)}`).join(', ')}`;

  return (
    <figure className="space-y-2">
      {series.length > 1 && (
        <figcaption className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
          {series.map((s) => (
            <span key={s.key} className="inline-flex items-center gap-1.5">
              <span aria-hidden className="h-2.5 w-2.5 rounded-sm" style={{ background: s.color }} />
              {s.label}
            </span>
          ))}
        </figcaption>
      )}
      {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- an image whose values can be read out one by one with the arrow keys */}
      <div
        ref={box}
        role="img"
        aria-label={shown === undefined ? `${title}, ${rows.length} values. Use the arrow keys to read them, or the table below.` : describe(rows[shown]!)}
        // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- see above
        tabIndex={0}
        className="relative touch-pan-y rounded-control outline-offset-2 focus-visible:outline-2 focus-visible:outline-brand"
        style={{ height: HEIGHT }}
        onPointerMove={(event) => setActive(at(event.clientX))}
        onPointerDown={(event) => setActive(at(event.clientX))}
        onPointerLeave={() => setActive(undefined)}
        onFocus={(event) => event.currentTarget.matches(':focus-visible') && setActive(last)}
        onBlur={() => setActive(undefined)}
        onKeyDown={(event) => {
          const step = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
          if (step === 0) return;
          event.preventDefault();
          setActive((a) => Math.min(last, Math.max(0, (a ?? last) + step)));
        }}
      >
        {width > 0 && (
          <svg width={width} height={HEIGHT} aria-hidden className="block">
            {ticks.map((t, i) => (
              <g key={t}>
                <line x1={left} x2={width - RIGHT} y1={y(t)} y2={y(t)} className={t === 0 ? 'stroke-border-strong' : 'stroke-border'} />
                <text x={left - 8} y={y(t) + 4} textAnchor="end" className="fill-muted text-xs tabular-nums">
                  {labels[i]}
                </text>
              </g>
            ))}
            {rows.map(
              (row, i) =>
                i % every === 0 && (
                  <text key={i} x={middle(i)} y={HEIGHT - 6} textAnchor={middle(i) + LABEL_WIDTH / 2 > width ? 'end' : 'middle'} className="fill-muted text-xs">
                    {formatBucket(String(row.date), bucket, true)}
                  </text>
                ),
            )}
            {shown !== undefined &&
              (chart.type === 'line' ? (
                <line x1={middle(shown)} x2={middle(shown)} y1={TOP} y2={HEIGHT - BOTTOM} className="stroke-muted" />
              ) : (
                <rect x={left + shown * slot} y={TOP} width={slot} height={HEIGHT - TOP - BOTTOM} className="fill-sunken" />
              ))}
            {rows.map((row, i) => {
              const stack = bars(row);
              return stack.map((bar, n) => {
                // Only the outer end of a stack is rounded; the others leave a gap of 2 pixels to the next.
                const outer = !stack.slice(n + 1).some((b) => Math.sign(b.to) === Math.sign(bar.to));
                const [from, to] = [y(bar.from), y(bar.to)];
                const end = outer || Math.abs(to - from) < 4 ? to : to + Math.sign(from - to) * 2;
                const x = middle(i) - barWidth / 2;
                return outer ? (
                  <path key={`${i}-${n}`} d={barPath(x, barWidth, from, to)} fill={bar.color} />
                ) : (
                  <rect key={`${i}-${n}`} x={x} width={barWidth} y={Math.min(from, end)} height={Math.abs(end - from)} fill={bar.color} />
                );
              });
            })}
            {chart.type === 'line' &&
              series.map((s) => (
                <g key={s.key}>
                  {stretches(s.key).map((stretch) => (
                    <polyline
                      key={stretch[0]}
                      points={stretch.map((i) => `${middle(i)},${y(valueOf(rows[i]!, s.key)!)}`).join(' ')}
                      fill="none"
                      stroke={s.color}
                      strokeWidth={2}
                      strokeLinejoin="round"
                      strokeLinecap="round"
                    />
                  ))}
                  {rows.map((row, i) => {
                    const value = valueOf(row, s.key);
                    const alone = valueOf(rows[i - 1] ?? {}, s.key) === null && valueOf(rows[i + 1] ?? {}, s.key) === null;
                    return value !== null && (i === shown || i === last || alone) && <circle key={i} cx={middle(i)} cy={y(value)} r={4.5} fill={s.color} strokeWidth={2} className="stroke-surface" />;
                  })}
                </g>
              ))}
          </svg>
        )}
        {shown !== undefined && width > 0 && (
          <div
            className="pointer-events-none absolute top-0 z-10 space-y-0.5 rounded-control border border-border bg-surface px-2.5 py-1.5 text-xs whitespace-nowrap shadow-pop"
            style={middle(shown) > width / 2 ? { right: width - middle(shown) + slot / 2 + 8 } : { left: middle(shown) + slot / 2 + 8 }}
          >
            <p className="text-muted">{formatBucket(String(rows[shown]!.date), bucket)}</p>
            {series.map((s) => (
              <p key={s.key} className="flex items-center gap-1.5">
                {series.length > 1 && <span aria-hidden className="h-2 w-2 rounded-sm" style={{ background: s.color }} />}
                <span className="font-semibold tabular-nums">{formatValue(rows[shown]![s.key], s.unit, currency)}</span> <span className="text-muted">{s.label}</span>
              </p>
            ))}
          </div>
        )}
      </div>
    </figure>
  );
}
