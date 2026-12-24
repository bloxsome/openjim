import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { toApiError, type ApiError } from './api';

export interface Query<T> {
  data: T | undefined;
  error: ApiError | null;
  /** True until the first answer arrives. */
  loading: boolean;
  /** True while a pull-to-refresh is running. */
  refreshing: boolean;
  /** Pull-to-refresh: shows the spinner. */
  refresh(): Promise<void>;
  /** Reload quietly, keeping what is on screen until the new answer arrives. */
  reload(): Promise<void>;
  /** Change the loaded data after a save. A reload still under way is dropped: it may hold the old values. */
  update(change: (data: T) => T): void;
}

/**
 * Loads data when the screen mounts, again whenever it regains focus, and on demand.
 * `key` identifies the request: when it changes the old data is dropped and loaded afresh.
 */
export function useQuery<T>(key: string, fetcher: () => Promise<T>): Query<T> {
  const [state, setState] = useState<{ key: string; data: T | undefined; error: ApiError | null }>({ key, data: undefined, error: null });
  const [refreshing, setRefreshing] = useState(false);
  const latest = useRef({ key, fetcher, seq: 0 });
  latest.current.key = key;
  latest.current.fetcher = fetcher;

  const reload = useCallback(async () => {
    const seq = ++latest.current.seq;
    const forKey = latest.current.key;
    try {
      const data = await latest.current.fetcher();
      if (seq === latest.current.seq) setState({ key: forKey, data, error: null });
    } catch (err) {
      // Keep showing what was loaded before; the error is shown alongside it.
      if (seq === latest.current.seq) setState((s) => ({ key: forKey, data: s.key === forKey ? s.data : undefined, error: toApiError(err) }));
    }
  }, []);

  const update = useCallback((change: (data: T) => T) => {
    latest.current.seq++;
    const forKey = latest.current.key;
    setState((s) => (s.key === forKey && s.data !== undefined ? { ...s, data: change(s.data) } : s));
  }, []);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    await reload();
    setRefreshing(false);
  }, [reload]);

  const focused = useRef(false);
  useFocusEffect(
    useCallback(() => {
      focused.current = true;
      void reload();
      return () => {
        focused.current = false;
      };
    }, [reload]),
  );
  // A changed key while the screen stays focused (another day, another gym).
  useEffect(() => {
    if (focused.current) void reload();
  }, [key, reload]);

  const current = state.key === key;
  return {
    data: current ? state.data : undefined,
    error: current ? state.error : null,
    loading: !current || (state.data === undefined && state.error === null),
    refreshing,
    refresh,
    reload,
    update,
  };
}
