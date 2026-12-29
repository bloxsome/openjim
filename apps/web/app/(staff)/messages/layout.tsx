'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { useStaff } from '@/lib/session';
import { ErrorNote, PageHeader } from '../../ui';

const SECTIONS = [
  { href: '/messages', label: 'Log' },
  { href: '/messages/broadcasts', label: 'Broadcasts' },
  { href: '/messages/automations', label: 'Automations' },
  { href: '/messages/templates', label: 'Templates' },
];

export default function MessagesLayout({ children }: { children: ReactNode }) {
  const { can } = useStaff();
  const pathname = usePathname();
  const isCurrent = (href: string) => pathname === href || (href !== '/messages' && pathname.startsWith(`${href}/`));

  if (!can('message.read')) {
    return (
      <>
        <PageHeader title="Messages" />
        <ErrorNote>Your role does not let you see messages. Ask an admin if you need to.</ErrorNote>
      </>
    );
  }
  return (
    <>
      <PageHeader title="Messages" subtitle="Email, texts and notifications to members, leads and staff" />
      <nav aria-label="Messages" className="mb-4 flex gap-1 overflow-x-auto border-b border-border">
        {SECTIONS.map((section) => (
          <Link
            key={section.href}
            href={section.href}
            aria-current={isCurrent(section.href) ? 'page' : undefined}
            className={`-mb-px whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium focus-visible:outline-2 focus-visible:outline-brand-ink ${
              isCurrent(section.href) ? 'border-brand-ink text-brand-ink' : 'border-transparent text-muted hover:text-text'
            }`}
          >
            {section.label}
          </Link>
        ))}
      </nav>
      {children}
    </>
  );
}
