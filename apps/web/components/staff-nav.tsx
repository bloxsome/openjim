'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useId, useRef, useState } from 'react';
import { api, type Person } from '@/lib/api';
import { fullName } from '@/lib/format';
import { useDebounced, useLoad } from '@/lib/hooks';
import { findDestinations, isActive, SETTINGS, type Area, type Destination, type Group, type IconName } from '@/lib/staff-nav';
import { statusLabels } from './people';

/** Outlines on a 24 by 24 grid, drawn with the text color. */
const ICONS: Record<IconName | 'search' | 'more', string> = {
  dashboard: 'M3 11l9-8 9 8v9a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z',
  'front-desk': 'M4 7V5a1 1 0 0 1 1-1h2M17 4h2a1 1 0 0 1 1 1v2M20 17v2a1 1 0 0 1-1 1h-2M7 20H5a1 1 0 0 1-1-1v-2M8 12l3 3 5-6',
  till: 'M3 6h18v12H3zM3 10h18M7 15h3',
  'my-schedule': 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2',
  inbox: 'M5 4h14l2 10v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-5zM3 14h5l1.5 3h5l1.5-3h5',
  people: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 6.5M18 14.5a6 6 0 0 1 3.5 5.5',
  leads: 'M10 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM3.5 20a6.5 6.5 0 0 1 13 0M19 7v6M16 10h6',
  waivers: 'M6 3h8l4 4v14H6zM14 3v4h4M9 16c1.5-3 2.5-3 3 0s1.5 1 3-1',
  messages: 'M4 5h16v11H9l-5 4z',
  schedule: 'M4 6h16v14H4zM4 10h16M8 3v4M16 3v4',
  appointments: 'M4 6h16v14H4zM8 3v4M16 3v4M9 14l2 2 4-4',
  workouts: 'M3 10v4M6 7v10M18 7v10M21 10v4M6 12h12',
  coaches: 'M12 3l2.5 5 5.5.8-4 3.9.9 5.5-4.9-2.6-4.9 2.6.9-5.5-4-3.9 5.5-.8z',
  plans: 'M3 12V4h8l10 10-8 8zM7.5 8.5h.01',
  billing: 'M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6',
  shop: 'M5 8h14l-1 13H6zM9 8V6a3 3 0 0 1 6 0v2',
  reports: 'M4 20V4M4 20h16M9 16v-5M13 16V8M17 16v-3',
  settings: 'M4 7h10M18 7h2M4 17h2M10 17h10M16 5v4M8 15v4',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM16 16l4.5 4.5',
  more: 'M4 7h16M4 12h16M4 17h16',
};

export function NavIcon({ name, size = 18 }: { name: keyof typeof ICONS; size?: number }) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="shrink-0"
    >
      <path d={ICONS[name]} />
    </svg>
  );
}

const FOCUS = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-ink';
const GROUP_LABEL = 'px-2.5 text-xs font-semibold tracking-wide text-muted uppercase';

/** How many things wait in an area, by its address. */
export type Counts = Partial<Record<string, number>>;

function Count({ value, className = '' }: { value: number | undefined; className?: string }) {
  if (!value) return null;
  return (
    <span className={`min-w-5 rounded-full bg-brand px-1.5 text-center text-xs font-semibold text-brand-text ${className}`}>
      {value > 99 ? '99+' : value}
      <span className="sr-only"> unread</span>
    </span>
  );
}

function AreaLink({ area, pathname, count, tile = false }: { area: Area; pathname: string; count?: number | undefined; tile?: boolean }) {
  const active = isActive(area.href, pathname);
  return (
    <Link
      href={area.href}
      aria-current={active ? 'page' : undefined}
      className={`flex items-center gap-2.5 rounded-lg px-2.5 text-sm ${FOCUS} ${tile ? 'min-h-11' : 'min-h-8'} ${
        active ? 'bg-brand-soft font-semibold text-brand-ink' : `font-medium text-text ${tile ? 'bg-background' : 'hover:bg-background'}`
      }`}
    >
      <NavIcon name={area.icon} />
      {area.label} <Count value={count} className="ml-auto" />
    </Link>
  );
}

/**
 * Every area the person may open, by group. `tiles` lays them out two across with room for a thumb, as the phone's sheet does.
 * Otherwise the groups fill the height they are given and scroll inside it, so that Settings and what is below stay in view on a low screen.
 */
export function GroupedNav({ label, groups, pathname, counts = {}, tiles = false }: { label: string; groups: Group[]; pathname: string; counts?: Counts; tiles?: boolean }) {
  const id = useId();
  return (
    <nav aria-label={label} className={`flex flex-col gap-3 ${tiles ? '' : 'min-h-0 flex-1'}`}>
      <div className={`flex flex-col gap-4 ${tiles ? '' : '-mx-1 min-h-0 flex-1 overflow-y-auto px-1 py-0.5'}`}>
        {groups.map((group, index) => (
        <div key={group.label}>
          <h2 id={`${id}-${index}`} className={`mb-1.5 ${tiles ? GROUP_LABEL.replace('px-2.5', '') : GROUP_LABEL}`}>
            {group.label}
          </h2>
          <ul aria-labelledby={`${id}-${index}`} className={tiles ? 'grid grid-cols-2 gap-x-2 gap-y-1' : 'space-y-0.5'}>
            {group.areas.map((area) => (
              <li key={area.href}>
                <AreaLink area={area} pathname={pathname} count={counts[area.href]} tile={tiles} />
              </li>
            ))}
          </ul>
        </div>
        ))}
      </div>
      <div className="border-t border-border pt-3">
        <AreaLink area={SETTINGS} pathname={pathname} tile={tiles} />
      </div>
    </nav>
  );
}

/** The phone's bar: the person's first four areas, and the way to the rest. */
export function BottomBar({ areas, pathname, counts, moreOpen, onMore }: { areas: Area[]; pathname: string; counts: Counts; moreOpen: boolean; onMore: () => void }) {
  const cell = `relative flex min-h-14 min-w-0 flex-1 flex-col items-center justify-center gap-1 rounded-lg text-[0.6875rem] ${FOCUS}`;
  const onIcon = 'absolute top-0.5 left-1/2 ml-1.5';
  // An area that is open but has no place in the bar is reached through More, so More is lit for it.
  const waitingElsewhere = Object.entries(counts).reduce((sum, [href, count = 0]) => (areas.some((area) => area.href === href) ? sum : sum + count), 0);
  const elsewhere = !areas.some((area) => isActive(area.href, pathname));
  return (
    <nav aria-label="Main" className="fixed inset-x-0 bottom-0 z-30 flex border-t border-border bg-surface px-1 pt-1 pb-[max(0.25rem,env(safe-area-inset-bottom))]">
      {areas.map((area) => {
        const active = isActive(area.href, pathname);
        return (
          <Link
            key={area.href}
            href={area.href}
            aria-current={active ? 'page' : undefined}
            className={`${cell} ${active ? 'font-semibold text-brand-ink' : 'font-medium text-muted'}`}
          >
            <NavIcon name={area.icon} size={22} />
            <span className="max-w-full truncate px-0.5">{area.label}</span>
            <Count value={counts[area.href]} className={onIcon} />
          </Link>
        );
      })}
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={moreOpen}
        onClick={onMore}
        className={`${cell} ${elsewhere || moreOpen ? 'font-semibold text-brand-ink' : 'font-medium text-muted'}`}
      >
        <NavIcon name="more" size={22} />
        More
        <Count value={waitingElsewhere} className={onIcon} />
      </button>
    </nav>
  );
}

/** Whether the keyboard in front of the person has a Command key. Search opens with either modifier. */
const onApple = () => typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

export function SearchButton({ onClick, compact = false }: { onClick: () => void; compact?: boolean }) {
  if (compact) {
    return (
      <button type="button" aria-label="Search or jump to" onClick={onClick} className={`flex h-11 w-11 items-center justify-center rounded-lg text-text hover:bg-background ${FOCUS}`}>
        <NavIcon name="search" size={22} />
      </button>
    );
  }
  return (
    // Named by what it shows, shortcut included: a name that left the shortcut out would not match the words on the button.
    <button
      type="button"
      aria-keyshortcuts="Control+K Meta+K"
      onClick={onClick}
      className={`flex min-h-10 w-full items-center gap-2 rounded-lg border border-border bg-background px-2.5 text-sm text-muted hover:text-text ${FOCUS}`}
    >
      <NavIcon name="search" size={16} />
      <span className="min-w-0 flex-1 truncate text-left">Search or jump to</span>
      <kbd className="rounded-md border border-border bg-surface px-1.5 py-0.5 font-sans text-xs font-semibold">
        {onApple() ? '⌘K' : 'Ctrl K'}
      </kbd>
    </button>
  );
}

interface Result {
  key: string;
  href: string;
  label: string;
  hint: string | undefined;
  icon: IconName;
}

const PEOPLE_SHOWN = 5;

/**
 * Search over the pages the person may open and, for those who may read them, the gym's people.
 * The field keeps the focus throughout; the arrow keys move through the results and Enter opens one.
 */
export function CommandBar({
  destinations,
  orgId,
  searchPeople,
  onClose,
}: {
  destinations: Destination[];
  orgId: string;
  searchPeople: boolean;
  onClose: () => void;
}) {
  const router = useRouter();
  const id = useId();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    // Focus moves here rather than with autoFocus, which would act before what had the focus could be noted.
    const previous = document.activeElement as HTMLElement | null;
    field.current?.focus();
    return () => previous?.focus?.();
  }, []);

  const name = useDebounced(query.trim());
  const lookUp = searchPeople && name.length >= 2;
  const people = useLoad<Person[]>(
    lookUp ? () => api.GET('/v1/orgs/{orgId}/people', { params: { path: { orgId }, query: { q: name, limit: PEOPLE_SHOWN } } }) : null,
    [orgId, name, lookUp],
  );

  const found = findDestinations(destinations, query);
  const toResult = (d: Destination): Result => ({ key: `${d.kind}:${d.href}`, href: d.href, label: d.label, hint: d.within, icon: d.icon });
  const sections: Array<{ title: string; results: Result[] }> = [
    { title: 'Pages', results: found.filter((d) => d.kind === 'page').map(toResult) },
    {
      title: 'People',
      // An answer to an earlier search is not shown under what is typed now.
      results: (lookUp && name === query.trim() && !people.loading ? (people.data ?? []) : []).map((person) => ({
        key: `person:${person.id}`,
        href: `/people/${person.id}`,
        label: fullName(person),
        hint: statusLabels[person.status],
        icon: person.status === 'lead' ? ('leads' as const) : ('people' as const),
      })),
    },
    { title: 'Actions', results: found.filter((d) => d.kind === 'action').map(toResult) },
  ].filter((section) => section.results.length > 0);
  const results = sections.flatMap((section) => section.results);
  const current = results[Math.min(active, results.length - 1)];
  const waiting = searchPeople && query.trim().length >= 2 && (name !== query.trim() || people.loading);

  useEffect(() => {
    list.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' });
  }, [current?.key]);

  function open(result: Result) {
    router.push(result.href);
    close.current();
  }

  function onKeyDown(event: React.KeyboardEvent) {
    const move = (to: number) => {
      event.preventDefault();
      if (results.length > 0) setActive((to + results.length) % results.length);
    };
    const at = current ? results.indexOf(current) : -1;
    if (event.key === 'ArrowDown') move(at + 1);
    else if (event.key === 'ArrowUp') move(at - 1);
    else if (event.key === 'Home' && results.length > 0) move(0);
    else if (event.key === 'End' && results.length > 0) move(results.length - 1);
    else if (event.key === 'Enter' && current) {
      event.preventDefault();
      open(current);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      close.current();
    } else if (event.key === 'Tab') {
      // The field is the dialog's only stop, so Tab has nowhere to go but out of it.
      event.preventDefault();
    }
  }

  return (
    // The dimmed page closes the dialog for a pointer; the keyboard has Escape.
    // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-overlay p-3 sm:p-4 sm:pt-[12vh]" onClick={(event) => event.target === event.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-label="Search or jump to" className="flex max-h-[80vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-border bg-surface shadow-xl">
        <div className="flex items-center gap-3 border-b border-border px-4 text-muted">
          <NavIcon name="search" size={20} />
          <input
            ref={field}
            type="text"
            role="combobox"
            aria-label={searchPeople ? 'Search pages and people' : 'Search pages'}
            aria-expanded="true"
            aria-controls={`${id}-results`}
            aria-activedescendant={current ? `${id}-${current.key}` : undefined}
            aria-autocomplete="list"
            autoComplete="off"
            spellCheck={false}
            placeholder={searchPeople ? 'Search pages and people' : 'Search pages'}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActive(0);
            }}
            onKeyDown={onKeyDown}
            className="h-14 min-w-0 flex-1 bg-transparent text-base text-text outline-none placeholder:text-muted"
          />
          <button type="button" tabIndex={-1} onClick={onClose} className="rounded-md border border-border px-1.5 py-0.5 text-xs font-semibold hover:text-text">
            Esc
          </button>
        </div>
        <div ref={list} id={`${id}-results`} role="listbox" aria-label="Results" className="min-h-0 flex-1 overflow-y-auto p-2">
          {sections.map((section) => (
            <div key={section.title} role="group" aria-labelledby={`${id}-${section.title}`}>
              <p id={`${id}-${section.title}`} className={`pt-2 pb-1 ${GROUP_LABEL}`}>
                {section.title}
              </p>
              {section.results.map((result) => (
                // The field handles the keys for every option; an option itself is never focused.
                // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/interactive-supports-focus
                <div
                  key={result.key}
                  id={`${id}-${result.key}`}
                  role="option"
                  aria-selected={result === current}
                  onClick={() => open(result)}
                  onPointerMove={() => setActive(results.indexOf(result))}
                  className={`flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-3 text-sm ${
                    result === current ? 'bg-brand-soft font-semibold text-brand-ink' : 'font-medium text-text'
                  }`}
                >
                  <NavIcon name={result.icon} />
                  <span className="min-w-0 flex-1 truncate">{result.label}</span>
                  {result.hint && <span className="text-xs font-normal text-muted">{result.hint}</span>}
                </div>
              ))}
            </div>
          ))}
          {results.length === 0 && !waiting && <p className="px-3 py-6 text-center text-sm text-muted">Nothing matches “{query.trim()}”. Try a page name{searchPeople ? ' or a person’s name' : ''}.</p>}
        </div>
        <p role="status" className="sr-only">
          {waiting ? 'Searching' : `${results.length} ${results.length === 1 ? 'result' : 'results'}`}
        </p>
        <div aria-hidden="true" className="hidden gap-4 border-t border-border bg-background px-4 py-2.5 text-xs text-muted sm:flex">
          <span>↑ ↓ to move</span>
          <span>Enter to open</span>
          <span>Esc to close</span>
        </div>
      </div>
    </div>
  );
}
