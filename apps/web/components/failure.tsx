'use client';

import { useEffect } from 'react';
import { Button, LinkButton } from '../app/ui';

/** What someone sees in place of a page that broke. */
export function Failure({ retry }: { retry: () => void }) {
  return (
    <div role="alert" className="mx-auto max-w-md space-y-4 py-8">
      <h1 className="font-display text-2xl">Something went wrong</h1>
      <p className="text-sm text-muted">This page could not be shown. What you had not saved yet is lost. If trying again does not help, reload the page.</p>
      <div className="flex flex-wrap gap-2">
        <Button onClick={retry}>Try again</Button>
        <LinkButton href="/">Go to the start page</LinkButton>
      </div>
    </div>
  );
}

const RELOAD_AFTER_MS = 15_000;

/** The same for a screen that nobody stands at with a keyboard: it loads the page again by itself. */
export function UnattendedFailure({ children }: { children: string }) {
  useEffect(() => {
    const timer = setInterval(() => {
      // Only once the server answers: the browser's own page about a missing connection would stay up for good.
      fetch(window.location.href, { cache: 'no-store' }).then(
        (response) => response.ok && window.location.reload(),
        () => undefined,
      );
    }, RELOAD_AFTER_MS);
    return () => clearInterval(timer);
  }, []);
  return (
    <main role="alert" className="flex min-h-dvh flex-col items-center justify-center gap-4 bg-surface p-8 text-center">
      <h1 className="font-display text-4xl sm:text-6xl">Something went wrong</h1>
      <p className="max-w-2xl text-xl sm:text-2xl">{children} This screen comes back by itself.</p>
    </main>
  );
}
