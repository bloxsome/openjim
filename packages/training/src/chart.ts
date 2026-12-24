import { progress, type Lift } from './lifts.js';
import { chartValue, formatScore, heaviestSet, type Score } from './scoring.js';
import { distanceNumber, formatDuration, formatLoad, loadNumber } from './units.js';

export interface Chart {
  kind: 'number' | 'time';
  /** What the vertical axis counts, for its caption. */
  unit: string;
  /** Oldest first. */
  points: Array<{ on: string; value: number; label: string }>;
}

/** Progress of a rep max, in the unit of the latest lift. */
export function liftChart(lifts: Lift[], reps: number): Chart {
  const points = progress(lifts, reps);
  const unit = points.at(-1)?.unit ?? 'kg';
  return { kind: 'number', unit, points: points.map((l) => ({ on: l.on, value: Number(loadNumber(l.grams, unit)), label: `${formatLoad(l)} × ${l.reps}` })) };
}

/** Attempts at a benchmark, newest first as the API lists them. Those without a single number, such as capped ones, are left out. */
export function benchmarkChart(attempts: Array<{ on: string; score: Score; level: { name: string } | null }>, repsPerRound: number | null): Chart {
  const latest = attempts[0]?.score;
  const points = attempts.flatMap(({ on, score, level }) => {
    const value = chartValue(score, repsPerRound);
    return value === null ? [] : [{ on, value: inUnit(value, latest!), label: level ? `${formatScore(score)}, ${level.name}` : formatScore(score) }];
  });
  return { kind: latest?.type === 'time' ? 'time' : 'number', unit: latest ? unitOf(latest) : '', points: points.reverse() };
}

function unitOf(score: Score): string {
  if (score.type === 'load') return heaviestSet(score.sets).unit;
  if (score.type === 'distance') return score.unit;
  return score.type === 'time' ? 'minutes' : score.type === 'calories' ? 'calories' : 'reps';
}

function inUnit(value: number, latest: Score): number {
  if (latest.type === 'load') return Number(loadNumber(value, heaviestSet(latest.sets).unit));
  if (latest.type === 'distance') return Number(distanceNumber(value, latest.unit));
  return value;
}

export const formatTick = (chart: Pick<Chart, 'kind'>, value: number) => (chart.kind === 'time' ? formatDuration(value) : String(Number(value.toFixed(2))));

const TIME_STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 18_000].map((s) => s * 1000);

/** The round values a chart's vertical axis is labelled with, enclosing every point. `time` values are milliseconds. */
export function axisTicks(values: number[], kind: 'number' | 'time'): number[] {
  const low = Math.min(...values);
  const high = Math.max(...values);
  // One flat line sits between two labels instead of on the edge.
  const span = Math.max(high - low, high * 0.05) || 1;
  const wanted = span / 3;
  let step: number;
  if (kind === 'time') step = TIME_STEPS.find((s) => s >= wanted) ?? TIME_STEPS.at(-1)!;
  else {
    const power = 10 ** Math.floor(Math.log10(wanted));
    step = [1, 2, 5, 10].map((n) => n * power).find((s) => s >= wanted)!;
  }
  const first = Math.max(0, Math.floor(low / step) * step - (low === high ? step : 0));
  const ticks = [first];
  do ticks.push(first + ticks.length * step);
  while (ticks.at(-1)! < high);
  return ticks;
}

/** Where each point sits across the chart, from 0 to 1, by date (YYYY-MM-DD, oldest first). */
export function datePositions(dates: string[]): number[] {
  const days = dates.map((d) => Date.parse(d));
  const span = days.at(-1)! - days[0]!;
  return days.map((d) => (span === 0 ? 0.5 : (d - days[0]!) / span));
}
