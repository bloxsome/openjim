'use client';

import { axisTicks, datePositions, formatTick, type Chart } from '@openjim/training';
import { useEffect, useRef, useState } from 'react';
import { formatCalendarDate } from '@/lib/format';

const HEIGHT = 220;
const TOP = 28;
const BOTTOM = 40;

/** One line of results over time. The pages that show it also list every value. */
export function ProgressChart({ chart, title }: { chart: Chart; title: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [active, setActive] = useState<number>();
  useEffect(() => {
    const element = box.current!;
    const observer = new ResizeObserver(() => setWidth(element.clientWidth));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const { points } = chart;
  const ticks = axisTicks(points.map((p) => p.value), chart.kind);
  const labels = ticks.map((t) => formatTick(chart, t));
  const left = Math.max(...labels.map((l) => l.length)) * 7 + 12;
  const right = 24;
  const across = datePositions(points.map((p) => p.on));
  const x = (i: number) => left + across[i]! * (width - left - right);
  const y = (value: number) => TOP + (1 - (value - ticks[0]!) / (ticks.at(-1)! - ticks[0]!)) * (HEIGHT - TOP - BOTTOM);
  const last = points.length - 1;
  // The label of the last point keeps clear of the line leading to it.
  const falling = last > 0 && points[last]!.value < points[last - 1]!.value;
  const shown = active === undefined ? undefined : points[Math.min(active, last)];
  const nearest = (clientX: number) => {
    const at = clientX - box.current!.getBoundingClientRect().left;
    return points.reduce((best, _, i) => (Math.abs(x(i) - at) < Math.abs(x(best) - at) ? i : best), 0);
  };
  const description = `${title}: ${points.map((p) => `${formatCalendarDate(p.on)}, ${p.label}`).join('; ')}`;

  return (
    <figure className="space-y-1">
      <figcaption className="text-sm font-medium">
        {title} <span className="font-normal text-muted">({chart.unit})</span>
      </figcaption>
      {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- an image whose points can be read out one by one with the arrow keys */}
      <div
        ref={box}
        role="img"
        aria-label={description}
        // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- see above
        tabIndex={0}
        className="relative touch-pan-y rounded-md outline-offset-2 focus-visible:outline-2 focus-visible:outline-brand-ink"
        style={{ height: HEIGHT }}
        onPointerMove={(event) => setActive(nearest(event.clientX))}
        onPointerDown={(event) => setActive(nearest(event.clientX))}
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
                <line x1={left} x2={width - right / 2} y1={y(t)} y2={y(t)} className="stroke-border" />
                <text x={left - 8} y={y(t) + 4} textAnchor="end" className="fill-muted text-xs tabular-nums">
                  {labels[i]}
                </text>
              </g>
            ))}
            {[...new Set(points.length > 1 ? [0, last] : [0])].map((i) => (
              <text key={i} x={x(i)} y={HEIGHT - 6} textAnchor={points.length === 1 ? 'middle' : i === 0 ? 'start' : 'end'} className="fill-muted text-xs">
                {formatCalendarDate(points[i]!.on).replace(/^\w+, /, '')}
              </text>
            ))}
            {active !== undefined && <line x1={x(Math.min(active, last))} x2={x(Math.min(active, last))} y1={TOP} y2={HEIGHT - BOTTOM} className="stroke-muted" />}
            <polyline points={points.map((p, i) => `${x(i)},${y(p.value)}`).join(' ')} fill="none" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" className="stroke-brand-ink" />
            {points.map((p, i) => (
              <circle key={i} cx={x(i)} cy={y(p.value)} r={i === active ? 6 : 4.5} strokeWidth={2} className="fill-brand-ink stroke-surface" />
            ))}
            {active === undefined && (
              <text x={x(last)} y={y(points[last]!.value) + (falling ? 20 : -12)} textAnchor={points.length === 1 ? 'middle' : 'end'} className="fill-text text-xs font-semibold">
                {points[last]!.label}
              </text>
            )}
          </svg>
        )}
        {shown && width > 0 && (
          <div
            className="pointer-events-none absolute top-0 rounded-md border border-border bg-surface px-2.5 py-1.5 text-xs whitespace-nowrap shadow-lg"
            style={x(Math.min(active!, last)) > width / 2 ? { right: width - x(Math.min(active!, last)) + 10 } : { left: x(Math.min(active!, last)) + 10 }}
          >
            <span className="font-semibold">{shown.label}</span> <span className="text-muted">{formatCalendarDate(shown.on)}</span>
          </div>
        )}
      </div>
    </figure>
  );
}
