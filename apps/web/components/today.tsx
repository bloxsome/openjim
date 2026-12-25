import type { ReactNode } from 'react';

/** Where a class or appointment stands against the clock. */
export type Phase = 'over' | 'now' | 'ahead';
export function phaseOf(at: { startsAt: string; endsAt: string }, now: number = Date.now()): Phase {
  if (Date.parse(at.endsAt) <= now) return 'over';
  return Date.parse(at.startsAt) <= now ? 'now' : 'ahead';
}

/** The plate-yellow mark for what is happening now; the quiet one for what comes next. */
export function Marker({ children, quiet = false }: { children: ReactNode; quiet?: boolean }) {
  return (
    <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-semibold whitespace-nowrap ${quiet ? 'bg-sunken text-muted' : 'bg-accent text-accent-text'}`}>{children}</span>
  );
}
