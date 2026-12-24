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
