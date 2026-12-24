/**
 * Loads are stored in whole grams, distances in whole millimetres and times in
 * whole milliseconds, next to the unit the person typed. Entries are limited to
 * the decimals below, which keeps the rounding to a whole gram or millimetre
 * smaller than half of the last digit: converting back gives exactly what was typed.
 */
export const LOAD_UNITS = ['lb', 'kg'] as const;
export type LoadUnit = (typeof LOAD_UNITS)[number];

export const DISTANCE_UNITS = ['m', 'km', 'mi', 'ft', 'in', 'cm'] as const;
export type DistanceUnit = (typeof DISTANCE_UNITS)[number];

interface UnitSize {
  /** Grams or millimetres in one unit. */
  size: number;
  decimals: number;
}
const loadSizes: Record<LoadUnit, UnitSize> = { lb: { size: 453.59237, decimals: 2 }, kg: { size: 1000, decimals: 3 } };
const distanceSizes: Record<DistanceUnit, UnitSize> = {
  m: { size: 1000, decimals: 3 },
  km: { size: 1_000_000, decimals: 3 },
  mi: { size: 1_609_344, decimals: 3 },
  ft: { size: 304.8, decimals: 2 },
  in: { size: 25.4, decimals: 1 },
  cm: { size: 10, decimals: 1 },
};

/** The largest values the server stores: 2,000 kg, 1,000 km, 100 hours. */
export const MAX_GRAMS = 2_000_000;
export const MAX_MILLIMETRES = 1_000_000_000;
export const MAX_MILLISECONDS = 360_000_000;

/** A typed positive decimal ("102.5", "102,5"), or null when it is not one or has too many decimals. */
export function parseDecimal(text: string, decimals: number): number | null {
  const match = /^(\d{0,9})(?:[.,](\d*))?$/.exec(text.trim());
  if (!match || (!match[1] && !match[2])) return null;
  if ((match[2] ?? '').length > decimals) return null;
  return Number(`${match[1] || '0'}.${match[2] || '0'}`);
}

const toCanonical = (text: string, { size, decimals }: UnitSize, max: number): number | null => {
  const value = parseDecimal(text, decimals);
  if (value === null) return null;
  const canonical = Math.round(value * size);
  return canonical >= 1 && canonical <= max ? canonical : null;
};
const fromCanonical = (canonical: number, { size, decimals }: UnitSize): string => String(Number((canonical / size).toFixed(decimals)));

export const parseLoad = (text: string, unit: LoadUnit) => toCanonical(text, loadSizes[unit], MAX_GRAMS);
/** The number alone, as it was typed when `unit` is the unit it was entered in. */
export const loadNumber = (grams: number, unit: LoadUnit) => fromCanonical(grams, loadSizes[unit]);
export const formatLoad = (load: { grams: number; unit: LoadUnit }) => `${loadNumber(load.grams, load.unit)} ${load.unit}`;
/** A load in another unit than it was entered in, to one decimal: for charts and comparisons. */
export const loadIn = (grams: number, unit: LoadUnit) => Number((grams / loadSizes[unit].size).toFixed(1));

export const parseDistance = (text: string, unit: DistanceUnit) => toCanonical(text, distanceSizes[unit], MAX_MILLIMETRES);
export const distanceNumber = (mm: number, unit: DistanceUnit) => fromCanonical(mm, distanceSizes[unit]);
export const formatDistance = (d: { mm: number; unit: DistanceUnit }) => `${distanceNumber(d.mm, d.unit)} ${d.unit}`;

/** Minutes and seconds typed in two boxes. Minutes may pass 59; seconds may not once there are minutes. */
export function parseTime(minutes: string, seconds: string): number | null {
  const min = minutes.trim() === '' ? 0 : parseDecimal(minutes, 0);
  const sec = seconds.trim() === '' ? 0 : parseDecimal(seconds, 3);
  if (min === null || sec === null || (min > 0 && sec >= 60)) return null;
  const ms = min * 60_000 + Math.round(sec * 1000);
  return ms >= 1 && ms <= MAX_MILLISECONDS ? ms : null;
}

/** 225500 -> "3:45.5"; an hour or more -> "1:02:03". */
export function formatDuration(ms: number): string {
  const { minutes, seconds } = timeParts(ms);
  const [whole, fraction] = seconds.split('.');
  const tail = `${whole!.padStart(2, '0')}${fraction ? `.${fraction}` : ''}`;
  if (minutes < 60) return `${minutes}:${tail}`;
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}:${tail}`;
}

/** What parseTime was given, for editing a stored time. */
export function timeParts(ms: number): { minutes: number; seconds: string } {
  return { minutes: Math.floor(ms / 60_000), seconds: String((ms % 60_000) / 1000) };
}

/** The smallest step a barbell can be loaded in: a pair of 2.5 lb or 1.25 kg plates. */
const PLATE_STEP: Record<LoadUnit, number> = { lb: 5, kg: 2.5 };

export function roundToPlates(grams: number, unit: LoadUnit): number {
  const step = PLATE_STEP[unit];
  const steps = Math.max(1, Math.round(grams / loadSizes[unit].size / step));
  return Math.round(steps * step * loadSizes[unit].size);
}
