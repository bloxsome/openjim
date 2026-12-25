'use client';

import { REPORT_KEYS, REPORTS } from '@openjim/contracts/reports';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useRef, type ReactNode } from 'react';
import { Loading } from '@/app/ui';
import { useStaff } from '@/lib/session';

/** What holds for every report. Grouping and location depend on the one that is open. */
const KEPT = new Set(['period', 'from', 'to', 'currency']);

function ReportTabs() {
  const { can } = useStaff();
  const pathname = usePathname();
  const search = useSearchParams();
  const query = new URLSearchParams([...search].filter(([key]) => KEPT.has(key))).toString();
  const tabs = useRef<HTMLElement>(null);
  // On a phone not all tabs fit, and the open one may be among those out of sight.
  useEffect(() => {
    const open = tabs.current?.querySelector<HTMLElement>('[aria-current]');
    if (open) tabs.current!.scrollLeft = open.offsetLeft - tabs.current!.offsetLeft - (tabs.current!.clientWidth - open.offsetWidth) / 2;
  }, [pathname]);
  return (
    <nav ref={tabs} aria-label="Reports" className="relative mb-6 flex gap-1 overflow-x-auto border-b border-border [scrollbar-width:none] max-sm:pr-10 max-sm:[mask-image:linear-gradient(to_right,black_calc(100%-2.5rem),transparent)]">
      {REPORT_KEYS.filter((key) => can(REPORTS[key].permission)).map((key) => {
        const current = pathname === `/reports/${key}`;
        return (
          <Link
            key={key}
            href={`/reports/${key}${query && `?${query}`}`}
            aria-current={current ? 'page' : undefined}
            className={`-mb-px whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-semibold transition-colors -outline-offset-2 coarse:py-3 ${
              current ? 'border-brand-ink text-brand-ink' : 'border-transparent text-muted hover:text-text'
            }`}
          >
            {REPORTS[key].title}
          </Link>
        );
      })}
    </nav>
  );
}

export default function ReportsLayout({ children }: { children: ReactNode }) {
  return (
    <Suspense fallback={<Loading />}>
      <ReportTabs />
      {children}
    </Suspense>
  );
}
