import { Dumbbell } from 'lucide-react';
import type { ReactNode } from 'react';
import { GymTheme } from './gym-theme';
import { SourceLink } from './source-link';

/** The product's mark: a dumbbell on a tile of the brand color. */
export function BrandMark({ size = 'md' }: { size?: 'md' | 'lg' }) {
  return (
    <span aria-hidden className={`grid shrink-0 place-items-center rounded-md bg-brand text-brand-text ${size === 'lg' ? 'h-11 w-11' : 'h-8 w-8'}`}>
      <Dumbbell size={size === 'lg' ? 24 : 18} strokeWidth={2.25} />
    </span>
  );
}

/**
 * The frame around every page someone meets before they are signed in:
 * signing in, joining, booking a trial. A strip with the mark,
 * then one column with the page's heading and what it is for.
 * `gym` names whose page it is, where the page belongs to one gym, and
 * `brandColor` is that gym's, where the address does not tell the server.
 */
export function AuthFrame({
  title,
  lead,
  gym,
  brandColor,
  wide = false,
  children,
  below,
}: {
  title: ReactNode;
  lead?: ReactNode;
  gym?: string | undefined;
  brandColor?: string | null | undefined;
  wide?: boolean;
  children: ReactNode;
  below?: ReactNode;
}) {
  return (
    <div className="flex min-h-dvh flex-col">
      <GymTheme color={brandColor} />
      <header className="border-b border-border bg-surface">
        <div className={`mx-auto flex min-h-14 items-center gap-2.5 px-4 ${wide ? 'max-w-2xl' : 'max-w-md'}`}>
          <BrandMark />
          <p className="font-display min-w-0 truncate text-base">{gym ?? 'OpenJim'}</p>
          {gym && <p className="ml-auto shrink-0 text-xs text-muted">on OpenJim</p>}
        </div>
      </header>
      <main className={`mx-auto w-full flex-1 px-4 pt-8 pb-10 sm:pt-14 ${wide ? 'max-w-2xl' : 'max-w-md'}`}>
        <h1 className="font-display text-[1.75rem] leading-tight wrap-anywhere sm:text-[2rem]">{title}</h1>
        {lead && <p className="mt-1.5 text-muted">{lead}</p>}
        <div className="mt-6">{children}</div>
        {below && <div className="mt-5 space-y-2 text-sm text-muted">{below}</div>}
      </main>
      <footer className="pb-6 text-center text-xs">
        <SourceLink />
      </footer>
    </div>
  );
}
