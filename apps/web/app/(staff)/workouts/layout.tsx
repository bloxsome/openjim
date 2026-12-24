'use client';

import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { SectionNav } from '@/components/section-nav';

const SECTIONS = [
  { href: '/workouts', label: 'Calendar' },
  { href: '/workouts/benchmarks', label: 'Benchmarks' },
  { href: '/workouts/movements', label: 'Movements' },
  { href: '/workouts/programs', label: 'Programs' },
  { href: '/workouts/settings', label: 'Settings' },
];

export default function WorkoutsLayout({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  // A single workout belongs to the calendar.
  const current = SECTIONS.find((s) => s.href !== '/workouts' && pathname === s.href) ?? SECTIONS[0]!;
  return (
    <>
      <SectionNav label="Workouts" sections={SECTIONS} current={current} />
      {children}
    </>
  );
}
