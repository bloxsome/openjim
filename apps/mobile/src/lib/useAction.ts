import { useCallback, useRef, useState } from 'react';
import { toApiError, type ApiError } from './api';

/**
 * Runs one request at a time for a screen. `busy` names the action in flight so its
 * button can show progress while the others are disabled; a failure lands in `error`.
 */
export function useAction() {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const running = useRef(false);

  const run = useCallback(async (name: string, action: () => Promise<void>): Promise<boolean> => {
    if (running.current) return false;
    running.current = true;
    setBusy(name);
    setError(null);
    try {
      await action();
      return true;
    } catch (err) {
      setError(toApiError(err));
      return false;
    } finally {
      running.current = false;
      setBusy(null);
    }
  }, []);

  return { busy, error, run, clearError: useCallback(() => setError(null), []) };
}

/** Runs one action of a screen and shows the sentence it answers with. Says whether it worked. */
export type Act = (name: string, action: () => Promise<string>) => Promise<boolean>;

/**
 * `useAction` for a screen that says what came of each action and then loads again, also after a failure: what was
 * refused is often refused because something has changed. `done` is the sentence, until the next action.
 */
export function useReportedAction(reload: () => Promise<void>) {
  const { busy, error, run } = useAction();
  const [done, setDone] = useState<string | null>(null);
  const act: Act = (name, action) =>
    run(name, async () => {
      setDone(null);
      try {
        setDone(await action());
      } finally {
        await reload();
      }
    });
  return { busy, error, done, setDone, act };
}
