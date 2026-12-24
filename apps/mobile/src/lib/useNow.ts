import { useEffect, useState } from 'react';

/** The current time, refreshed every `everyMs`, so screens notice when a check-in window opens or a class starts. */
export function useNow(everyMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(timer);
  }, [everyMs]);
  return now;
}
