'use client';

import { Button, LinkButton } from '../app/ui';

/** What someone sees in place of a page that broke. */
export function Failure({ retry }: { retry: () => void }) {
  return (
    <div role="alert" className="mx-auto max-w-md space-y-4 py-8">
      <h1 className="text-xl font-semibold">Something went wrong</h1>
      <p className="text-sm text-muted">This page could not be shown. What you had not saved yet is lost. If trying again does not help, reload the page.</p>
      <div className="flex flex-wrap gap-2">
        <Button onClick={retry}>Try again</Button>
        <LinkButton href="/">Go to the start page</LinkButton>
      </div>
    </div>
  );
}
