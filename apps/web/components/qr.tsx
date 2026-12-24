'use client';

import { memberCode, STEP_SECONDS, stepAt } from '@openjim/checkin-code';
import { qrSquares } from '@openjim/checkin-code/qr';
import { useEffect, useMemo, useState } from 'react';
import { api, type CheckinCodeCredential } from '@/lib/api';
import { useLoad } from '@/lib/hooks';
import { Loading, LoadError } from '@/app/ui';

/** Black on white whatever the theme, with the light margin scanners need. Sized by its container. */
export function QrCode({ text, label }: { text: string; label: string }) {
  const { path, size } = useMemo(() => {
    const squares = qrSquares(text);
    return { size: squares.length, path: squares.flatMap((row, y) => row.map((dark, x) => (dark ? `M${x} ${y}h1v1h-1z` : ''))).join('') };
  }, [text]);
  return (
    <svg viewBox={`0 0 ${size} ${size}`} role="img" aria-label={label} shapeRendering="crispEdges" className="block w-full rounded-md bg-white p-2">
      <path d={path} fill="#000" />
    </svg>
  );
}

/** The signed-in member's check-in code, which changes by itself. Once loaded it goes on without a connection. */
export function RotatingCode({ orgId }: { orgId: string }) {
  const credential = useLoad<CheckinCodeCredential & { ahead: number }>(async () => {
    const result = await api.POST('/v1/my/orgs/{orgId}/checkin-code', { params: { path: { orgId } } });
    return { ...result, data: result.data && { ...result.data, ahead: Date.parse(result.data.serverTime) - Date.now() } };
  }, [orgId]);
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, []);

  if (credential.error) return <LoadError error={credential.error} onRetry={credential.reload} />;
  if (!credential.data) return <Loading />;
  const now = Date.now() + credential.data.ahead;
  const seconds = STEP_SECONDS - Math.floor(now / 1000 - stepAt(now) * STEP_SECONDS);
  return (
    <div className="mx-auto w-56 space-y-2 text-center" data-testid="rotating-code" data-code={memberCode(credential.data, now)}>
      <QrCode text={memberCode(credential.data, now)} label="Your check-in code" />
      <p className="text-xs text-muted">New code in {seconds} s</p>
    </div>
  );
}
