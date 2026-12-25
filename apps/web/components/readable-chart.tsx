'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';

/** The width of the box a chart is drawn in, which follows the page, and the value in it that is pointed at or read out. */
export function useChartBox() {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [active, setActive] = useState<number>();
  useEffect(() => {
    const element = box.current!;
    const observer = new ResizeObserver(() => setWidth(element.clientWidth));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return { box, width, active, setActive };
}

/** The box itself: an image whose values can be pointed at, or read out one by one with the arrow keys. */
export function ChartBox({
  chart: { box, setActive },
  label,
  height,
  last,
  valueAt,
  children,
}: {
  chart: ReturnType<typeof useChartBox>;
  label: string;
  height: number;
  /** The index of the last value. */
  last: number;
  /** The index of the value this many pixels from the left of the box. */
  valueAt: (x: number) => number;
  children: ReactNode;
}) {
  const point = (clientX: number) => setActive(valueAt(clientX - box.current!.getBoundingClientRect().left));
  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- an image whose values can be read out one by one with the arrow keys
    <div
      ref={box}
      role="img"
      aria-label={label}
      // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- see above
      tabIndex={0}
      className="relative touch-pan-y rounded-md outline-offset-2 focus-visible:outline-2 focus-visible:outline-brand-ink"
      style={{ height }}
      onPointerMove={(event) => point(event.clientX)}
      onPointerDown={(event) => point(event.clientX)}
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
      {children}
    </div>
  );
}

/** A line across the chart for each tick, with its label to the left. */
export function ValueAxis({
  ticks,
  labels,
  from,
  to,
  y,
  zero = false,
}: {
  ticks: number[];
  labels: string[];
  from: number;
  to: number;
  y: (value: number) => number;
  /** Whether the line at zero stands out, for charts with values on both sides of it. */
  zero?: boolean;
}) {
  return ticks.map((t, i) => (
    <g key={t}>
      <line x1={from} x2={to} y1={y(t)} y2={y(t)} className={zero && t === 0 ? 'stroke-border-strong' : 'stroke-border'} />
      <text x={from - 8} y={y(t) + 4} textAnchor="end" className="fill-muted text-xs tabular-nums">
        {labels[i]}
      </text>
    </g>
  ));
}
