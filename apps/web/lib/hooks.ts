'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { errorCode, errorMessage, newRequestId, OFFLINE, type ApiResult } from './api';

export interface Loaded<T> {
  data: T | undefined;
  error: string | undefined;
  loading: boolean;
  reload: () => void;
  /** Show this value now, e.g. the fresh list a write just returned. A read still on its way is dropped. */
  set: (data: T) => void;
}

const sameDeps = (a: readonly unknown[], b: readonly unknown[]) => a.length === b.length && a.every((dep, i) => Object.is(dep, b[i]));

/** Whether an answer only says that it did not work this time. Any other refusal is about what was asked for: it is gone, or not theirs to see. */
const passing = (status: number) => status >= 500 || status === 408 || status === 429;

/**
 * Run an API read when the component mounts and whenever `deps` change.
 * Pass null to skip (e.g. while the org is not known yet). `reload` runs it
 * again and keeps showing the previous data until the new answer arrives.
 *
 * When the server cannot be reached or fails, data already there for the same `deps` stays, next to an error that says it may
 * be old: a page must not lose what someone is in the middle of. So a page tests `data` before `error`, and shows both.
 * Data for other `deps` goes, or it would stand under the name of another person or place.
 */
export function useLoad<T>(fetcher: (() => Promise<ApiResult<T>>) | null, deps: readonly unknown[]): Loaded<T> {
  const [state, setState] = useState<{ data?: T; dataDeps?: readonly unknown[]; error?: string; loading: boolean }>({ loading: true });
  const [tick, setTick] = useState(0);
  const latest = useRef(fetcher);
  latest.current = fetcher;
  const latestDeps = useRef(deps);
  latestDeps.current = deps;
  const enabled = fetcher !== null;
  // Raised by `set`, so that an older read arriving afterwards does not overwrite the newer value.
  const epoch = useRef(0);

  useEffect(() => {
    const run = latest.current;
    if (!run) return;
    let cancelled = false;
    const started = epoch.current;
    const stale = () => cancelled || started !== epoch.current;
    const failed = (error: string) =>
      setState((s) =>
        s.dataDeps && sameDeps(s.dataDeps, deps) ? { ...s, error: `${error} What you see may be out of date.`, loading: false } : { error, loading: false },
      );
    setState((s) => ({ ...s, loading: true }));
    run()
      .then((result) => {
        if (stale()) return;
        if (result.response.status === 401) {
          window.location.assign('/login');
          return;
        }
        if (result.response.ok) return setState({ data: result.data, dataDeps: deps, loading: false });
        const error = errorMessage(result.error, 'Could not load this');
        if (passing(result.response.status)) failed(error);
        else setState({ error, loading: false });
      })
      .catch(() => {
        if (!stale()) failed(OFFLINE);
      });
    return () => {
      cancelled = true;
    };
    // oxlint-disable-next-line react/exhaustive-deps -- the caller lists what the read depends on
  }, [enabled, tick, ...deps]);

  const reload = useCallback(() => setTick((t) => t + 1), []);
  const set = useCallback((data: T) => {
    epoch.current += 1;
    setState({ data, dataDeps: latestDeps.current, loading: false });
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

/** The time, looked at again every half minute, so that what opens or ends does so on a page left open. */
export function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** Goes to the part of the page named after the # in the address once `ready`: the browser looked for it before the page had its data. */
export function useHashScroll(ready: boolean) {
  useEffect(() => {
    if (ready && window.location.hash) document.getElementById(window.location.hash.slice(1))?.scrollIntoView();
  }, [ready]);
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
      const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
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
