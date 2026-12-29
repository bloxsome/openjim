import type { ReactNode } from 'react';
import { PublicGymTheme } from '@/components/public-gym-theme';

export default async function GuestBookingLayout({ params, children }: { params: Promise<{ token: string }>; children: ReactNode }) {
  const { token } = await params;
  return (
    <>
      <PublicGymTheme path={`appointments/${encodeURIComponent(token)}`} />
      {children}
    </>
  );
}
