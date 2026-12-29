'use client';

import { ChevronLeft, Printer } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { GymTheme } from '@/components/gym-theme';
import { QrCode } from '@/components/qr';
import { api, type GymCode, type Location, type Org } from '@/lib/api';
import { useLoad } from '@/lib/hooks';
import { Button, LoadError, Loading } from '../../../ui';

/** A sheet to print. Outside the staff layout, so that the page is the poster. */
export default function PosterPage() {
  const { orgId, locationId } = useParams<{ orgId: string; locationId: string }>();
  const org = useLoad<Org>(() => api.GET('/v1/orgs/{orgId}', { params: { path: { orgId } } }), [orgId]);
  const locations = useLoad<Location[]>(() => api.GET('/v1/orgs/{orgId}/locations', { params: { path: { orgId } } }), [orgId]);
  const code = useLoad<GymCode>(() => api.GET('/v1/orgs/{orgId}/locations/{locationId}/gym-code', { params: { path: { orgId, locationId } } }), [orgId, locationId]);

  return (
    // Paper is light: the sheet looks the same on screen as it prints, whatever the theme.
    <div data-theme="light" className="min-h-dvh bg-background print:min-h-0">
      <GymTheme color={org.data?.brandColor} />
      <main className="mx-auto max-w-2xl px-4 py-6 text-center sm:px-6 sm:py-8 print:max-w-none print:p-0">
        <div className="mb-6 flex items-center justify-between print:hidden">
          <Link href="/settings" className="inline-flex min-h-10 items-center gap-1 text-sm font-semibold text-brand-ink coarse:min-h-11">
            <ChevronLeft aria-hidden size={18} strokeWidth={1.75} />
            Settings
          </Link>
          <Button onClick={() => window.print()}>
            <Printer aria-hidden size={18} strokeWidth={1.75} />
            Print
          </Button>
        </div>
        <LoadError error={code.error ?? org.error ?? locations.error} onRetry={code.reload} />
        {code.data && org.data && locations.data ? (
          <article className="space-y-7 rounded-xl border border-border bg-surface px-6 py-10 sm:px-10 sm:py-14 print:border-0">
            <div>
              <p className="font-display text-2xl break-words">{org.data.name}</p>
              <p className="text-lg text-muted">{locations.data.find((l) => l.id === locationId)?.name}</p>
            </div>
            <h1 className="font-display text-6xl leading-none sm:text-7xl">Check in here</h1>
            <div className="mx-auto w-80 max-w-full rounded-xl border-4 border-text p-2">
              <QrCode text={code.data.url} label="Check-in code of this location" />
            </div>
            <p className="text-xl">Point your phone’s camera at the code, or enter this in the app:</p>
            <p data-testid="poster-code" className="font-mono text-4xl font-semibold tracking-widest">
              {code.data.code.slice(0, 5)} {code.data.code.slice(5)}
            </p>
          </article>
        ) : (
          !code.error && <Loading />
        )}
      </main>
    </div>
  );
}
