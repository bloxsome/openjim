'use client';

import { Search } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { api, type Person } from '@/lib/api';
import { fullName } from '@/lib/format';
import { useDebounced, useLoad } from '@/lib/hooks';
import { Avatar, Badge } from '@/app/ui';
import { statusLabels, statusTones } from './people';

export interface PaletteDestination {
  href: string;
  label: string;
  group: string;
}

type Result = { key: string; href: string; kind: 'page' } & PaletteDestination | { key: string; href: string; kind: 'person'; person: Person };

/**
 * Search that is one keystroke away on every staff screen: people by name,
 * email or phone, and the pages the signed-in person may open.
 */
export function CommandPalette({ orgId, destinations, searchPeople }: { orgId: string; destinations: PaletteDestination[]; searchPeople: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [cursor, setCursor] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const listId = useId();
  const search = useDebounced(q.trim(), 180);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setOpen((was) => !was);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    if (!open) return;
    setQ('');
    setCursor(0);
    input.current?.focus();
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const button = trigger.current;
    return () => {
      document.body.style.overflow = overflow;
      button?.focus();
    };
  }, [open]);

  const people = useLoad<Person[]>(
    open && searchPeople && search.length >= 2 ? () => api.GET('/v1/orgs/{orgId}/people', { params: { path: { orgId }, query: { q: search, limit: 6, offset: 0 } } }) : null,
    [orgId, search, open, searchPeople],
  );

  const results = useMemo<Result[]>(() => {
    const words = q.trim().toLowerCase();
    const pages = destinations
      .filter((d) => words === '' || d.label.toLowerCase().includes(words) || d.group.toLowerCase().includes(words))
      .map((d) => ({ ...d, key: `page:${d.href}`, kind: 'page' as const }));
    const found = search.length >= 2 && words.length >= 2 ? (people.data ?? []).map((person) => ({ key: `person:${person.id}`, href: `/people/${person.id}`, kind: 'person' as const, person })) : [];
    return [...found, ...(words === '' ? pages : pages.slice(0, 8))];
  }, [q, search, destinations, people.data]);

  useEffect(() => setCursor(0), [results.length]);

  function go(result: Result | undefined) {
    if (!result) return;
    setOpen(false);
    router.push(result.href);
  }

  const mac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
  const firstPage = results.findIndex((r) => r.kind === 'page');

  return (
    <>
      <button
        ref={trigger}
        type="button"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        className="flex min-h-10 w-full max-w-md items-center gap-2 rounded-control border border-border bg-surface px-3 text-left text-sm text-muted transition-colors hover:border-border-strong coarse:min-h-11"
      >
        <Search aria-hidden size={16} className="shrink-0" />
        <span className="min-w-0 flex-1 truncate">{searchPeople ? 'Find a person or a page' : 'Find a page'}</span>
        <kbd className="hidden rounded border border-border bg-sunken px-1.5 py-0.5 font-sans text-[0.6875rem] font-semibold text-muted sm:block">{mac ? '⌘K' : 'Ctrl K'}</kbd>
      </button>

      {open && (
        <div
          role="presentation"
          className="oj-fade fixed inset-0 z-50 flex items-start justify-center bg-black/55 p-3 backdrop-blur-[2px] sm:p-[12vh_1rem_1rem]"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setOpen(false);
          }}
        >
          <div role="dialog" aria-modal="true" aria-label="Search" className="oj-rise flex max-h-[80dvh] w-full max-w-xl flex-col overflow-hidden rounded-card border border-border bg-surface shadow-pop">
            <div className="flex items-center gap-3 border-b border-border px-4">
              <Search aria-hidden size={18} className="shrink-0 text-muted" />
              <input
                ref={input}
                type="text"
                role="combobox"
                aria-expanded="true"
                aria-controls={listId}
                aria-activedescendant={results[cursor] ? `${listId}-${cursor}` : undefined}
                aria-label={searchPeople ? 'Find a person or a page' : 'Find a page'}
                placeholder={searchPeople ? 'Name, email, phone or page' : 'Page name'}
                autoComplete="off"
                spellCheck={false}
                value={q}
                onChange={(event) => setQ(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'ArrowDown') {
                    event.preventDefault();
                    setCursor((c) => Math.min(results.length - 1, c + 1));
                  } else if (event.key === 'ArrowUp') {
                    event.preventDefault();
                    setCursor((c) => Math.max(0, c - 1));
                  } else if (event.key === 'Enter') {
                    event.preventDefault();
                    go(results[cursor]);
                  } else if (event.key === 'Escape' || event.key === 'Tab') {
                    event.preventDefault();
                    setOpen(false);
                  }
                }}
                className="min-h-14 min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted/70"
              />
              <button type="button" onClick={() => setOpen(false)} className="rounded border border-border px-1.5 py-0.5 text-[0.6875rem] font-semibold text-muted hover:text-text">
                Esc
              </button>
            </div>
            <div id={listId} role="listbox" aria-label="Results" className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2">
              {results.map((result, index) => (
                <div key={result.key} role="presentation">
                  {result.kind === 'page' && index === firstPage && <p className="px-3 pt-2 pb-1 text-xs font-semibold text-muted">Pages</p>}
                  {result.kind === 'person' && index === 0 && <p className="px-3 pt-2 pb-1 text-xs font-semibold text-muted">People</p>}
                  <div
                    id={`${listId}-${index}`}
                    role="option"
                    aria-selected={index === cursor}
                    onMouseMove={() => setCursor(index)}
                    tabIndex={-1}
                    onClick={() => go(result)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') go(result);
                    }}
                    className={`flex min-h-11 cursor-pointer items-center gap-3 rounded-control px-3 py-1.5 ${index === cursor ? 'bg-brand/10' : ''}`}
                  >
                    {result.kind === 'person' ? (
                      <>
                        <Avatar name={fullName(result.person)} size="sm" />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-semibold">{fullName(result.person)}</span>
                          <span className="block truncate text-xs text-muted">{result.person.email ?? result.person.phone ?? 'No email or phone'}</span>
                        </span>
                        <Badge tone={statusTones[result.person.status]}>{statusLabels[result.person.status]}</Badge>
                      </>
                    ) : (
                      <>
                        <span className="min-w-0 flex-1 truncate font-medium">{result.label}</span>
                        <span className="text-xs text-muted">{result.group}</span>
                      </>
                    )}
                  </div>
                </div>
              ))}
              {results.length === 0 && (
                <p className="px-3 py-8 text-center text-sm text-muted">
                  {people.loading && search.length >= 2 ? 'Searching…' : `Nothing matches “${q.trim()}”. Try part of a name, an email address or a phone number.`}
                </p>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}

const THEMES = ['system', 'light', 'dark'] as const;
type Theme = (typeof THEMES)[number];
export const THEME_STORAGE_KEY = 'openjim.theme';

/** Light, dark, or whatever the device uses. Kept on this device only. */
export function useTheme(): [Theme, (theme: Theme) => void] {
  const [theme, setTheme] = useState<Theme>('system');
  useEffect(() => {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (stored === 'light' || stored === 'dark') setTheme(stored);
  }, []);
  return [
    theme,
    (next) => {
      setTheme(next);
      if (next === 'system') {
        window.localStorage.removeItem(THEME_STORAGE_KEY);
        delete document.documentElement.dataset.theme;
      } else {
        window.localStorage.setItem(THEME_STORAGE_KEY, next);
        document.documentElement.dataset.theme = next;
      }
    },
  ];
}
export { THEMES, type Theme };
