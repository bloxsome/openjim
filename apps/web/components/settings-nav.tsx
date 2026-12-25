'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';

interface Entry {
  id: string;
  label: string;
}

/** How far below the top of the window a section starts to count as the one being read. */
const READING_LINE = 140;

/** Brings a section to just under what sticks to the top of the window: the search bar, and on a phone the picker too. */
function reveal(section: HTMLElement | null, smooth = false) {
  if (!section) return;
  const covered = window.matchMedia('(min-width: 1024px)').matches ? 80 : 132;
  window.scrollTo({ top: section.getBoundingClientRect().top + window.scrollY - covered, behavior: smooth ? 'smooth' : 'instant' });
}

const slug = (title: string) =>
  title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

/**
 * A long page of cards with a list of them beside it (a picker on a phone).
 * The list is read from the cards themselves, so one that a role may not see is not listed,
 * and every card can be linked to as `#its-title`.
 */
export function SettingsSections({ label, children }: { label: string; children: ReactNode }) {
  const body = useRef<HTMLDivElement>(null);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [current, setCurrent] = useState<string>();
  /** A link to one section is followed once that section is there, and again while the ones above it still load. */
  const followHash = useRef(true);

  useEffect(() => {
    const element = body.current!;
    const read = () => {
      const found: Entry[] = [];
      for (const section of element.querySelectorAll<HTMLElement>(':scope > section')) {
        const title = section.querySelector('h2')?.textContent?.trim();
        if (!title) continue;
        if (!section.id) section.id = slug(title);
        found.push({ id: section.id, label: title });
      }
      setEntries((before) => (before.length === found.length && before.every((e, i) => e.id === found[i]!.id) ? before : found));
      const hash = decodeURIComponent(window.location.hash.slice(1));
      if (followHash.current && hash) reveal(document.getElementById(hash));
    };
    read();
    const observer = new MutationObserver(read);
    observer.observe(element, { childList: true, subtree: true });
    const settle = () => (followHash.current = false);
    window.addEventListener('wheel', settle, { passive: true });
    window.addEventListener('touchmove', settle, { passive: true });
    window.addEventListener('keydown', settle);
    const timer = window.setTimeout(settle, 4000);
    return () => {
      observer.disconnect();
      window.removeEventListener('wheel', settle);
      window.removeEventListener('touchmove', settle);
      window.removeEventListener('keydown', settle);
      window.clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    const mark = () => {
      const atEnd = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2;
      let open = entries[0]?.id;
      for (const entry of entries) {
        const top = document.getElementById(entry.id)?.getBoundingClientRect().top;
        if (top !== undefined && top <= READING_LINE) open = entry.id;
      }
      setCurrent(atEnd && entries.length ? entries.at(-1)!.id : open);
    };
    mark();
    window.addEventListener('scroll', mark, { passive: true });
    window.addEventListener('resize', mark);
    return () => {
      window.removeEventListener('scroll', mark);
      window.removeEventListener('resize', mark);
    };
  }, [entries]);

  const go = (id: string) => {
    followHash.current = false;
    window.history.replaceState(null, '', `#${id}`);
    const section = document.getElementById(id);
    reveal(section, true);
    // The heading takes the focus so that reading goes on from there.
    const heading = section?.querySelector<HTMLElement>('h2');
    if (heading) {
      heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
    }
  };

  return (
    <div className="lg:grid lg:grid-cols-[11.5rem_minmax(0,1fr)] lg:items-start lg:gap-8">
      {entries.length > 1 && (
        <>
          <div className="sticky top-[61px] z-20 -mx-4 mb-4 border-b border-border bg-background/90 px-4 py-2 backdrop-blur-md sm:-mx-8 sm:px-8 lg:hidden">
            <label className="flex items-center gap-3 text-sm">
              <span className="shrink-0 font-semibold">Jump to</span>
              <select
                value={current ?? ''}
                onChange={(event) => go(event.target.value)}
                className="min-h-10 w-full min-w-0 rounded-control border border-border-strong bg-surface px-3 text-sm coarse:min-h-11"
              >
                {entries.map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {entry.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <nav aria-label={label} className="sticky top-20 hidden max-h-[calc(100dvh-6rem)] flex-col overflow-y-auto border-l border-border lg:flex">
            {entries.map((entry) => (
              <a
                key={entry.id}
                href={`#${entry.id}`}
                aria-current={entry.id === current ? 'location' : undefined}
                onClick={(event) => {
                  event.preventDefault();
                  go(entry.id);
                }}
                className={`-ml-px border-l-2 py-1.5 pr-2 pl-3 text-sm transition-colors -outline-offset-2 ${
                  entry.id === current ? 'border-brand font-semibold text-text' : 'border-transparent text-muted hover:border-border-strong hover:text-text'
                }`}
              >
                {entry.label}
              </a>
            ))}
          </nav>
        </>
      )}
      <div ref={body} className={`min-w-0 space-y-6 ${entries.length > 1 ? '' : 'lg:col-span-2'}`}>
        {children}
      </div>
    </div>
  );
}
