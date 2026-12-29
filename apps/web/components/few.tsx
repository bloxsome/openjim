'use client';

import { useState, type ReactNode } from 'react';
import { Button } from '@/app/ui';

/** The first few of a list that can grow long, and a button for the rest, so that what comes after the list stays within reach. */
export function Few<T>({ items, few, noun, children }: { items: T[]; few: number; /** What they are, e.g. "classes". */ noun: string; children: (shown: T[]) => ReactNode }) {
  const [all, setAll] = useState(false);
  // A button in place of a single item would save nothing.
  const cut = !all && items.length > few + 1;
  return (
    <>
      {children(cut ? items.slice(0, few) : items)}
      {cut && (
        <div className="mt-3 border-t border-border pt-2">
          <span className="-ml-3">
            <Button small variant="ghost" onClick={() => setAll(true)}>
              Show all {items.length} {noun}
            </Button>
          </span>
        </div>
      )}
    </>
  );
}
