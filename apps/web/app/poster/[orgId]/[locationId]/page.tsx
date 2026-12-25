'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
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
    <main className="mx-auto max-w-2xl px-6 py-8 text-center print:max-w-none print:py-0">
      <div className="mb-8 flex items-center justify-between print:hidden">
        <Link href="/settings" className="text-sm text-brand-ink underline">
          ← Settings
        </Link>
        <Button onClick={() => window.print()}>Print</Button>
      </div>
      <LoadError error={code.error ?? org.error ?? locations.error} onRetry={code.reload} />
      {code.data && org.data && locations.data ? (
        <article data-theme="light" className="space-y-6 rounded-xl border border-border bg-surface p-6 sm:p-10 print:border-0">
          <p className="text-xl text-muted">
            {org.data.name} · {locations.data.find((l) => l.id === locationId)?.name}
          </p>
          <h1 className="text-5xl font-bold">Check in here</h1>
          <div className="mx-auto w-80 max-w-full">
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
  );
}
