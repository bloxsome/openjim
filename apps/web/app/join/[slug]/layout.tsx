import type { ReactNode } from 'react';
import { PublicGymTheme } from '@/components/public-gym-theme';

export default async function GymLayout({ params, children }: { params: Promise<{ slug: string }>; children: ReactNode }) {
  const { slug } = await params;
  return (
    <>
      <PublicGymTheme path={`orgs/${encodeURIComponent(slug)}`} />
      {children}
    </>
  );
}
