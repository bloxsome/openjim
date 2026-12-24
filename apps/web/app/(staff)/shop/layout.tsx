'use client';

import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { CommerceProvider, useCommerceStatus } from '@/components/commerce';
import { SectionNav } from '@/components/section-nav';
import { useStaff } from '@/lib/session';

const SECTIONS = [
  { href: '/shop', label: 'Sales' },
  { href: '/shop/products', label: 'Products' },
  { href: '/shop/stock', label: 'Stock history' },
  { href: '/shop/stocktakes', label: 'Stocktakes' },
];

export default function ShopLayout({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const { can } = useStaff();
  const status = useCommerceStatus(can('retail.manage'), pathname);
  // Gyms that sell nowhere else are not shown that they could; the way in is where they enter their keys.
  const register = status?.connection ?? status?.available.find((a) => a.keysStored) ?? (pathname === '/shop/register' ? status?.available[0] : undefined);
  const sections = register ? [...SECTIONS, { href: '/shop/register', label: register.displayName }] : SECTIONS;
  const current = sections.find((s) => s.href !== '/shop' && pathname.startsWith(s.href)) ?? SECTIONS[0]!;
  return (
    <CommerceProvider status={status}>
      {can('retail.manage') && <SectionNav label="Shop" sections={sections} current={current} />}
      {children}
    </CommerceProvider>
  );
}
