'use client';

import Link from 'next/link';
import { useEffect, useRef } from 'react';

export interface Section {
  href: string;
  label: string;
}

/** The pages of one area, as a strip of links above them. */
export function SectionNav({ label, sections, current }: { label: string; sections: Section[]; current: Section }) {
  const strip = useRef<HTMLElement>(null);
  // On a phone the strip scrolls sideways, and the open section may be off to the right.
  useEffect(() => {
    const link = strip.current?.querySelector<HTMLElement>('[aria-current]');
    if (link) strip.current!.scrollLeft = link.offsetLeft + link.offsetWidth - strip.current!.clientWidth;
  }, [current.href]);
  return (
    <nav ref={strip} aria-label={label} className="relative mb-6 flex gap-1 overflow-x-auto border-b border-border">
      {sections.map((section) => (
        <Link
          key={section.href}
          href={section.href}
          aria-current={section === current ? 'page' : undefined}
          className={`-mb-px whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium focus-visible:outline-2 focus-visible:outline-brand-ink ${
            section === current ? 'border-brand-ink text-brand-ink' : 'border-transparent text-muted hover:text-text'
          }`}
        >
          {section.label}
        </Link>
      ))}
    </nav>
  );
}
