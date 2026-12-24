'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { errorCode, errorMessage, newRequestId, type ApiResult } from './api';

export interface Loaded<T> {
  data: T | undefined;
  error: string | undefined;
  loading: boolean;
  reload: () => void;
  /** Show this value now, e.g. the fresh list a write just returned. A read still on its way is dropped. */
  set: (data: T) => void;
}

/**
 * Run an API read when the component mounts and whenever `deps` change.
 * Pass null to skip (e.g. while the org is not known yet). `reload` runs it
 * again and keeps showing the previous data until the new answer arrives.
 */
export function useLoad<T>(fetcher: (() => Promise<ApiResult<T>>) | null, deps: readonly unknown[]): Loaded<T> {
  const [state, setState] = useState<{ data?: T; error?: string; loading: boolean }>({ loading: true });
  const [tick, setTick] = useState(0);
  const latest = useRef(fetcher);
  latest.current = fetcher;
  const enabled = fetcher !== null;
  // Raised by `set`, so that an older read arriving afterwards does not overwrite the newer value.
  const epoch = useRef(0);

  useEffect(() => {
    const run = latest.current;
    if (!run) return;
    let cancelled = false;
    const started = epoch.current;
    const stale = () => cancelled || started !== epoch.current;
    setState((s) => ({ ...s, loading: true }));
    run()
      .then((result) => {
        if (stale()) return;
        if (result.response.status === 401) {
          window.location.assign('/login');
          return;
        }
        if (!result.response.ok) setState({ error: errorMessage(result.error, 'Could not load this'), loading: false });
        else setState({ data: result.data as T, loading: false });
      })
      .catch(() => {
        if (!stale()) setState({ error: 'Could not reach the server. Check your connection and try again.', loading: false });
      });
    return () => {
      cancelled = true;
    };
    // oxlint-disable-next-line react/exhaustive-deps -- the caller lists what the read depends on
  }, [enabled, tick, ...deps]);

  const reload = useCallback(() => setTick((t) => t + 1), []);
  const set = useCallback((data: T) => {
    epoch.current += 1;
    setState({ data, loading: false });
  }, []);
  return { data: state.data, error: state.error, loading: state.loading, reload, set };
}

/** The open tab of a page, kept in the address as ?tab= so that links and emails can point at one. */
export function useTab<T extends string>(tabs: ReadonlyArray<{ id: T }>, first: T): [T, (tab: T) => void] {
  const [tab, setTab] = useState(first);
  useEffect(() => {
    const wanted = new URLSearchParams(window.location.search).get('tab');
    const found = tabs.find((t) => t.id === wanted);
    if (found) setTab(found.id);
    // Read once: from then on the state leads and the address follows.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const open = useCallback(
    (next: T) => {
      setTab(next);
      window.history.replaceState(null, '', next === first ? window.location.pathname : `?tab=${next}`);
    },
    [first],
  );
  return [tab, open];
}

/** A value that follows `value` after it has stopped changing for `ms`. */
export function useDebounced<T>(value: T, ms = 250): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return debounced;
}

const PAGE = 50;
const API_MAX = 200;

/** The newest items of a list that grows with "Load more". `read` fetches one page; `reset` goes back to the first. */
export function useNewest<T extends { id: string }>(read: (limit: number, offset: number) => Promise<ApiResult<T[]>>, deps: readonly unknown[]) {
  const [count, setCount] = useState(PAGE);
  // One more than is shown, to know whether there are more; one request up to the most the API returns at once.
  const list = useLoad<T[]>(async () => {
    const wanted = count + 1;
    const found = new Map<string, T>();
    for (let offset = 0; ; offset += API_MAX) {
      const limit = Math.min(API_MAX, wanted - offset);
      const result = await read(limit, offset);
      if (!result.data) return result;
      for (const item of result.data) found.set(item.id, item);
      if (result.data.length < limit || offset + limit >= wanted) return { data: [...found.values()], response: result.response };
    }
  }, [...deps, count]);
  return {
    ...list,
    rows: (list.data ?? []).slice(0, count),
    more: (list.data?.length ?? 0) > count,
    loadMore: useCallback(() => setCount((n) => n + PAGE), []),
    reset: useCallback(() => setCount(PAGE), []),
  };
}

/** Read again every few seconds while `active`, and less often once it has gone on for a while. */
export function usePoll(active: boolean, { loading, reload }: Pick<Loaded<unknown>, 'loading' | 'reload'>, ms = 2000) {
  const times = useRef(0);
  useEffect(() => {
    if (!active) times.current = 0;
    if (!active || loading) return;
    const timer = setTimeout(() => {
      times.current += 1;
      reload();
    }, times.current < 30 ? ms : Math.max(ms, 15_000));
    return () => clearTimeout(timer);
  }, [active, loading, reload, ms]);
}

/**
 * Ask before a click on a link, or closing the tab, throws away typed text.
 * Runs before Next's own link handling, so any link on the page is covered.
 * The browser's back button is not: the router offers no way to hold it.
 */
export function useUnsavedWarning(dirty: boolean, question: string) {
  useEffect(() => {
    if (!dirty) return;
    const onUnload = (event: BeforeUnloadEvent) => event.preventDefault();
    const onClick = (event: MouseEvent) => {
      const link = (event.target as Element | null)?.closest?.('a[href]');
      const elsewhere = event.ctrlKey || event.metaKey || event.shiftKey || link?.getAttribute('target') === '_blank';
      if (!link || elsewhere || window.confirm(question)) return;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener('beforeunload', onUnload);
    document.addEventListener('click', onClick, true);
    return () => {
      window.removeEventListener('beforeunload', onUnload);
      document.removeEventListener('click', onClick, true);
    };
  }, [dirty, question]);
}

/**
 * The request id of a command that must not be done twice. `idFor(what)` keeps giving the same id until `settle` hears a
 * definite answer or `what` changes: when an answer is lost, or the server could not tell how it went, sending again asks
 * about the same command instead of starting another.
 *
 * Leave `what` out of a form that can be corrected between two tries: the server compares the content, and answers
 * `already_sent` when an earlier try with other content went through. The id stays then too, so that pressing the button
 * once more cannot do it a second time. Whoever wants that closes the form, looks, and starts again.
 */
export function useRequestId() {
  const held = useRef<{ what: string; id: string }>(undefined);
  const idFor = useCallback((what = ''): string => {
    if (held.current?.what !== what) held.current = { what, id: newRequestId() };
    return held.current.id;
  }, []);
  const settle = useCallback((result: ApiResult) => {
    if (result.response.status < 500 && errorCode(result.error) !== 'already_sent') held.current = undefined;
  }, []);
  return { idFor, settle };
}
