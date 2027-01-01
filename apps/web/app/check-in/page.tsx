'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { appointmentBooking, canCheckIn, classBooking, MemberCheckInButton, opensAtLabel, opensToday } from '@/components/member-checkin';
import { api, OFFLINE, type Me, type MemberOf, type MyAppointment, type MyCheckinSettings, type MyFamily, type MyReservation } from '@/lib/api';
import { formatDayTime } from '@/lib/format';
import { useLoad } from '@/lib/hooks';
import { CircleCheck } from 'lucide-react';
import { AuthFrame } from '@/components/auth-frame';
import { Button, Card, EmptyState, ErrorNote, LinkButton, LoadError, Loading } from '../ui';

/**
 * Where the code on a poster or kiosk leads. The code is in the address after
 * the #, so it is in no server log. Opening the page checks nobody in: a link
 * can be opened by a preview or by mistake, so the member taps the booking.
 */
export default function CheckInPage() {
  const router = useRouter();
  const [code, setCode] = useState<string>();
  const [me, setMe] = useState<Me>();
  const [error, setError] = useState<string>();

  const load = useCallback(async () => {
    setError(undefined);
    try {
      const { data, response } = await api.GET('/v1/me');
      if (response.status === 401) return router.replace(`/login?next=/check-in${window.location.hash}`);
      if (!data) return setError('Could not load your account. Try again.');
      setMe(data);
    } catch {
      setError(OFFLINE);
    }
  }, [router]);
  useEffect(() => {
    // Scanning again in the same tab changes the part after the # only.
    const read = () => setCode(window.location.hash.slice(1));
    read();
    window.addEventListener('hashchange', read);
    void load();
    return () => window.removeEventListener('hashchange', read);
  }, [load]);

  return (
    <AuthFrame title="Check in" brandColor={me?.memberOf.length === 1 ? me.memberOf[0]!.brandColor : undefined}>
      <div className="space-y-6">
        {error && (
          <>
            <ErrorNote>{error}</ErrorNote>
            <Button onClick={() => void load()}>Try again</Button>
          </>
        )}
        {!me && !error && <Loading askAhead="/v1/me" />}
        {me?.memberOf.length === 0 && <EmptyState title="You are not a member of a gym yet">Ask your gym for its join link and sign up there.</EmptyState>}
        {me?.memberOf.map((gym) => (
          <GymBookings key={gym.orgId} gym={gym} gymCode={code} />
        ))}
        <div className="flex flex-wrap gap-3">
          <LinkButton href="/member">My member page</LinkButton>
          <a href={`${process.env.OPENJIM_APP_SCHEME}://check-in-code${code ? `?code=${encodeURIComponent(code)}` : ''}`} className="inline-flex min-h-10 items-center px-2 font-semibold text-brand-ink underline coarse:min-h-11">
            Open in the app
          </a>
        </div>
      </div>
    </AuthFrame>
  );
}

/** The member's own bookings at a gym, and those of each child they are a guardian of. */
function GymBookings({ gym, gymCode }: { gym: MemberOf; gymCode: string | undefined }) {
  const family = useLoad<MyFamily>(() => api.GET('/v1/my/orgs/{orgId}/family', { params: { path: { orgId: gym.orgId } } }), [gym.orgId]);
  return (
    <>
      <OpenBookings gym={gym} gymCode={gymCode} />
      <LoadError error={family.error} onRetry={family.reload} />
      {family.data?.children.map((child) => <OpenBookings key={child.personId} gym={gym} child={child} gymCode={gymCode} />)}
    </>
  );
}

function OpenBookings({ gym, child, gymCode }: { gym: MemberOf; child?: MyFamily['children'][number]; gymCode: string | undefined }) {
  const path = { orgId: gym.orgId };
  const params = child ? { path, header: { 'x-person-id': child.personId } } : { path };
  const settings = useLoad<MyCheckinSettings>(() => api.GET('/v1/my/orgs/{orgId}/checkin-settings', { params: { path } }), [gym.orgId]);
  const bookings = useLoad<MyReservation[]>(() => api.GET('/v1/my/orgs/{orgId}/reservations', { params }), [gym.orgId]);
  const appointments = useLoad<MyAppointment[]>(() => api.GET('/v1/my/orgs/{orgId}/appointments', { params }), [gym.orgId]);
  const rules = settings.data;
  const loaded = bookings.data && appointments.data;
  const mine = [...(bookings.data ?? []).map(classBooking), ...(appointments.data ?? []).map(appointmentBooking)].sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
  const error = settings.error ?? bookings.error ?? appointments.error;
  const reload = () => {
    bookings.reload();
    appointments.reload();
  };
  const now = Date.now();
  const open = rules ? mine.filter((b) => canCheckIn(b, rules, now) || (b.checkedIn && Date.parse(b.endsAt) >= now)) : [];
  const next = rules && mine.find((b) => opensToday(b, rules, now));

  return (
    <Card title={child ? `${child.firstName} at ${gym.orgName}` : gym.orgName}>
      <LoadError
        error={error}
        onRetry={() => {
          settings.reload();
          reload();
        }}
      />
      {(!rules || !loaded) && !error && <Loading />}
      {rules?.appCheckin === 'off' && <p className="text-sm text-muted">This gym does not take check-ins from phones. Check in at the kiosk or the front desk.</p>}
      {rules && rules.appCheckin !== 'off' && loaded && open.length === 0 && (
        <p className="text-sm text-muted">
          {next ? `${next.name}: ${opensAtLabel(next, rules)}.` : `${child ? `${child.firstName} has` : 'You have'} no booking that is open for check-in now.`}{' '}
          <Link href="/member" className="font-semibold text-brand-ink underline">
            Book a class
          </Link>
        </p>
      )}
      {rules && open.length > 0 && (
        <ul aria-label={`${child ? `${child.firstName}: open` : 'Open'} for check-in at ${gym.orgName}`} className="divide-y divide-border">
          {open.map((b) => (
            <li key={b.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
              <span className="min-w-0">
                <span className="text-base font-semibold">{b.name}</span>
                <span className="tabular-nums block text-sm text-muted">{formatDayTime(b.startsAt, b.timezone)}</span>
              </span>
              {b.checkedIn ? (
                <span className="oj-rise inline-flex items-center gap-1.5 font-semibold text-success">
                  <CircleCheck aria-hidden size={20} strokeWidth={1.75} />
                  Checked in
                </span>
              ) : (
                <MemberCheckInButton
                  big orgId={gym.orgId} personId={child?.personId} booking={b} settings={rules} gymCode={gymCode || undefined} onDone={reload} />
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
