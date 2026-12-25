'use client';

import { axisTicks } from '@openjim/training';
import { formatBucket, formatTick, formatValue, ticksWithZero, type Bucket, type Column, type Row } from '@/lib/report';
import { ChartBox, useChartBox, ValueAxis } from './readable-chart';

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
const COLORS = ['var(--color-brand-ink)', '#f47230', '#00b894', '#f2a600', '#ee7fac'];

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

const valueOf = (row: Row, key: string): number | null => (typeof row[key] === 'number' ? row[key] : null);
const total = (row: Row, keys: string[]) => keys.reduce((n, key) => n + (valueOf(row, key) ?? 0), 0);

interface Series {
  key: string;
  label: string;
  unit: Column['unit'];
  color: string;
  sign: number;
}

/** The pieces of one column, stacked away from zero in the order of the series. */
function stackOf(row: Row, series: Series[]): Bar[] {
  let [up, low] = [0, 0];
  return series.flatMap(({ key, color, sign }) => {
    const value = (valueOf(row, key) ?? 0) * sign;
    if (value === 0) return [];
    const from = value > 0 ? up : low;
    if (value > 0) up += value;
    else low += value;
    return [{ color, from, to: from + value }];
  });
}

/** Unbroken stretches of a line; a day without a value interrupts it. */
function stretches(rows: Row[], key: string): number[][] {
  const found: number[][] = [[]];
  rows.forEach((row, i) => (valueOf(row, key) === null ? found.push([]) : found.at(-1)!.push(i)));
  return found.filter((s) => s.length > 0);
}

/** Where things are drawn: the middle of a row's slot, and the height of a value. */
interface Scale {
  middle: (i: number) => number;
  y: (value: number) => number;
}

function Columns({ rows, series, barWidth, scale: { middle, y } }: { rows: Row[]; series: Series[]; barWidth: number; scale: Scale }) {
  return rows.map((row, i) => {
    const stack = stackOf(row, series);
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
  });
}

function Lines({ rows, series, shown, scale: { middle, y } }: { rows: Row[]; series: Series[]; shown: number | undefined; scale: Scale }) {
  const last = rows.length - 1;
  return series.map((s) => (
    <g key={s.key}>
      {stretches(rows, s.key).map((stretch) => (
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
  ));
}

function Legend({ series }: { series: Series[] }) {
  return (
    <figcaption className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
      {series.map((s) => (
        <span key={s.key} className="inline-flex items-center gap-1.5">
          <span aria-hidden className="h-2.5 w-2.5 rounded-sm" style={{ background: s.color }} />
          {s.label}
        </span>
      ))}
    </figcaption>
  );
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
  const box = useChartBox();
  const { width, active } = box;

  const down = chart.type === 'stacked' ? chart.down : [];
  const series: Series[] = [...chart.y, ...down].map((key, i) => {
    const { label, unit } = columns.find((c) => c.key === key)!;
    return { key, label, unit, color: COLORS[i]!, sign: down.includes(key) ? -1 : 1 };
  });
  const { unit } = series[0]!;

  const heights =
    chart.type === 'stacked' ? rows.flatMap((row) => [total(row, chart.y), -total(row, down)]) : rows.flatMap((row) => chart.y.map((key) => valueOf(row, key)).filter((v) => v !== null));
  const ticks = chart.type === 'line' && heights.length ? axisTicks(heights, 'number') : ticksWithZero(heights, unit === 'count');
  const labels = ticks.map((t) => formatTick(Math.abs(t) * (chart.type === 'stacked' ? 1 : Math.sign(t)), unit, currency));
  const left = Math.max(...labels.map((l) => l.length)) * 8 + 12;
  const slot = Math.max(0, width - left - RIGHT) / rows.length;
  const scale: Scale = {
    middle: (i) => left + (i + 0.5) * slot,
    y: (value) => TOP + (1 - (value - ticks[0]!) / (ticks.at(-1)! - ticks[0]!)) * (HEIGHT - TOP - BOTTOM),
  };
  const { middle, y } = scale;

  const last = rows.length - 1;
  const every = Math.max(1, Math.ceil(LABEL_WIDTH / (slot || 1)));
  const shown = active === undefined ? undefined : Math.min(active, last);
  const slotAt = (x: number) => Math.min(last, Math.max(0, Math.floor((x - left) / slot)));
  const describe = (row: Row) => `${formatBucket(String(row.date), bucket)}: ${series.map((s) => `${s.label} ${formatValue(row[s.key], s.unit, currency)}`).join(', ')}`;

  return (
    <figure className="space-y-2">
      {series.length > 1 && <Legend series={series} />}
      <ChartBox
        chart={box}
        label={shown === undefined ? `${title}, ${rows.length} values. Use the arrow keys to read them, or the table below.` : describe(rows[shown]!)}
        height={HEIGHT}
        last={last}
        valueAt={slotAt}
      >
        {width > 0 && (
          <svg width={width} height={HEIGHT} aria-hidden className="block">
            <ValueAxis ticks={ticks} labels={labels} from={left} to={width - RIGHT} y={y} zero />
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
            {chart.type === 'line' ? (
              <Lines rows={rows} series={series} shown={shown} scale={scale} />
            ) : (
              <Columns rows={rows} series={series} barWidth={Math.max(1, Math.min(MAX_BAR, slot - 2))} scale={scale} />
            )}
          </svg>
        )}
        {shown !== undefined && width > 0 && (
          <div
            className="pointer-events-none absolute top-0 z-10 space-y-0.5 rounded-md border border-border bg-surface px-2.5 py-1.5 text-xs whitespace-nowrap shadow-lg"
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
      </ChartBox>
    </figure>
  );
}
