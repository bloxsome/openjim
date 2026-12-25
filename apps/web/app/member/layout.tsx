'use client';

import { CalendarClock, Dumbbell, House, LogOut, QrCode, Trophy } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useCallback, useEffect, useLayoutEffect, useState, type ReactNode } from 'react';
import { ConfirmEmailNotice, endSession } from '@/components/account';
import { actFor, api, type Me, type MemberOf, type MyFamily } from '@/lib/api';
import { useLoad } from '@/lib/hooks';
import { MemberContext } from '@/lib/session';
import { Button, EmptyState, ErrorNote, LoadError, Loading, Select } from '../ui';
import { THEMES, useTheme } from '@/components/command-palette';
import { RotatingCode } from '@/components/qr';
import { SourceLink } from '@/components/source-link';

const MEMBER_ORG_KEY = 'openjim.memberOrg';

const NAV = [
  { href: '/member', label: 'Home', icon: House },
  { href: '/member/appointments', label: 'Appointments', icon: CalendarClock },
  { href: '/member/workouts', label: 'Workouts', icon: Dumbbell },
  { href: '/member/records', label: 'Records', icon: Trophy },
];

export default function MemberLayout({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [me, setMe] = useState<Me>();
  const [error, setError] = useState<string>();
  const [leaving, setLeaving] = useState(false);
  const [chosen, setChosen] = useState<string>();
  const [codeOpen, setCodeOpen] = useState(false);
  const [theme, setTheme] = useTheme();

  const loadMe = useCallback(async () => {
    try {
      const { data, response } = await api.GET('/v1/me');
      if (response.status === 401) return router.replace('/login');
      if (!data) return setError('Could not load your account. Try again.');
      if (data.memberOf.length === 0 && data.memberships.length > 0) return router.replace('/');
      setError(undefined);
      setMe(data);
    } catch {
      setError('Could not reach the server. Check your connection and try again.');
    }
  }, [router]);

  useEffect(() => {
    // The mobile app opens this page for one gym. Kept before anything else, because signing in first drops the address.
    const asked = new URLSearchParams(window.location.search).get('gym');
    if (asked) window.localStorage.setItem(MEMBER_ORG_KEY, asked);
    setChosen(window.localStorage.getItem(MEMBER_ORG_KEY) ?? undefined);
    void loadMe();
  }, [loadMe]);

  async function signOut() {
    setLeaving(true);
    const problem = await endSession();
    if (problem) setError(problem);
    else router.replace('/login');
  }

  if (error) {
    return (
      <main className="mx-auto max-w-md space-y-4 p-8">
        <ErrorNote>{error}</ErrorNote>
        <Button onClick={() => void (leaving ? signOut() : loadMe())}>Try again</Button>
      </main>
    );
  }
  if (!me) {
    return (
      <main className="p-8">
        <Loading />
      </main>
    );
  }
  const gym = me.memberOf.find((m) => m.orgId === chosen) ?? me.memberOf[0];
  const isActive = (href: string) => (href === '/member' ? pathname === href : pathname === href || pathname.startsWith(`${href}/`));
  const toggleCode = () => {
    setCodeOpen((open) => !open);
    // The code opens at the top of the page, wherever the page was scrolled to.
    window.scrollTo({ top: 0 });
  };

  return (
    <div className="min-h-dvh">
      <a href="#content" className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-control focus:bg-brand focus:px-3 focus:py-2 focus:text-brand-text">
        Skip to the page
      </a>
      <header className="sticky top-0 z-30 border-b border-border bg-background/85 backdrop-blur-md">
        <div className="mx-auto flex max-w-5xl items-center gap-3 px-4 py-2.5">
          <span aria-hidden className="grid h-8 w-8 shrink-0 place-items-center rounded-control bg-accent text-accent-text">
            <Dumbbell size={18} strokeWidth={2.25} />
          </span>
          <h1 className="font-display min-w-0 flex-1 truncate text-lg leading-tight sm:flex-none sm:max-w-64">{gym?.orgName ?? 'OpenJim'}</h1>
          {gym && (
            <nav aria-label="Member" className="hidden min-w-0 flex-1 gap-1 sm:flex">
              {NAV.map((item) => {
                const active = isActive(item.href);
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    aria-current={active ? 'page' : undefined}
                    className={`flex min-h-9 items-center rounded-control px-3 text-sm font-semibold whitespace-nowrap transition-colors coarse:min-h-11 ${
                      active ? 'bg-brand/10 text-brand' : 'text-muted hover:bg-sunken hover:text-text'
                    }`}
                  >
                    {item.label}
                  </Link>
                );
              })}
            </nav>
          )}
          {gym && (
            <span className="hidden sm:block">
              <Button small variant={codeOpen ? 'secondary' : 'primary'} aria-expanded={codeOpen} aria-controls="checkin-code" onClick={toggleCode}>
                <QrCode aria-hidden size={16} strokeWidth={1.75} />
                {codeOpen ? 'Hide code' : 'Show code'}
              </Button>
            </span>
          )}
          <button
            type="button"
            onClick={() => void signOut()}
            className="inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-control px-2 text-sm font-semibold text-muted transition-colors hover:bg-sunken hover:text-text coarse:min-h-11"
          >
            <LogOut aria-hidden size={16} strokeWidth={1.75} />
            Sign out
          </button>
        </div>
      </header>

      <main id="content" className="mx-auto max-w-5xl px-4 pt-5 pb-28 sm:pt-8 sm:pb-12">
        {me.emailVerified === false && <ConfirmEmailNotice email={me.user.email} onConfirmed={() => void loadMe()} />}

        {me.memberOf.length > 1 && gym && (
          <div className="mb-6 max-w-xs">
            <Select
              label="Gym"
              value={gym.orgId}
              onChange={(event) => {
                window.localStorage.setItem(MEMBER_ORG_KEY, event.target.value);
                setChosen(event.target.value);
              }}
            >
              {me.memberOf.map((m) => (
                <option key={m.orgId} value={m.orgId}>
                  {m.orgName}
                </option>
              ))}
            </Select>
          </div>
        )}

        {gym ? (
          <Member key={gym.orgId} gym={gym} ownName={me.user.name} codeOpen={codeOpen} onHideCode={() => setCodeOpen(false)}>
            {children}
          </Member>
        ) : (
          <EmptyState title="You are not a member of a gym yet">Ask your gym for its join link and sign up there with this email address.</EmptyState>
        )}

        <footer className="mt-10 flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-border pt-4 text-sm text-muted">
          <p className="min-w-0 break-words">Signed in as {me.user.name}</p>
          <label className="flex items-center gap-2">
            Appearance
            <select
              value={theme}
              onChange={(event) => setTheme(event.target.value as (typeof THEMES)[number])}
              className="min-h-8 rounded-control border border-border-strong bg-surface px-2 text-sm text-text coarse:min-h-11"
            >
              <option value="system">Same as device</option>
              <option value="light">Light</option>
              <option value="dark">Dark</option>
            </select>
          </label>
          {me.memberships.length > 0 && (
            <Link href="/" className="font-semibold text-brand underline">
              Staff console
            </Link>
          )}
          <span className="sm:ml-auto">
            <SourceLink />
          </span>
        </footer>
      </main>

      {/* Phone: the pages under the thumb, with the code for the door in the middle. */}
      {gym && (
        <nav aria-label="Member" className="fixed inset-x-0 bottom-0 z-40 flex border-t border-border bg-surface/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-md sm:hidden">
          {NAV.slice(0, 2).map(tab)}
          <button
            type="button"
            aria-label={codeOpen ? 'Hide code' : 'Show code'}
            aria-expanded={codeOpen}
            aria-controls="checkin-code"
            onClick={toggleCode}
            className="flex min-h-14 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 px-1 text-[0.6875rem] font-semibold -outline-offset-2"
          >
            <span className={`grid h-7 w-11 place-items-center rounded-full transition-colors ${codeOpen ? 'bg-sunken text-text' : 'bg-brand text-brand-text'}`}>
              <QrCode aria-hidden size={18} strokeWidth={2} />
            </span>
            <span className={codeOpen ? 'text-text' : 'text-brand'}>Code</span>
          </button>
          {NAV.slice(2).map(tab)}
        </nav>
      )}
    </div>
  );

  function tab(item: (typeof NAV)[number]) {
    const active = isActive(item.href);
    return (
      <Link
        key={item.href}
        href={item.href}
        aria-current={active ? 'page' : undefined}
        className={`flex min-h-14 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 text-[0.6875rem] font-semibold tracking-tight -outline-offset-2 ${active ? 'text-brand' : 'text-muted'}`}
      >
        <item.icon aria-hidden size={20} strokeWidth={active ? 2.25 : 1.75} />
        <span className="max-w-full truncate">{item.label}</span>
      </Link>
    );
  }
}

const childKey = (orgId: string) => `openjim.memberChild.${orgId}`;

/** The pages of one gym: about the member, or about a child of theirs whom they switch to. */
function Member({ gym, ownName, codeOpen, onHideCode, children }: { gym: MemberOf; ownName: string; codeOpen: boolean; onHideCode: () => void; children: ReactNode }) {
  const { orgId } = gym;
  const family = useLoad<MyFamily>(() => api.GET('/v1/my/orgs/{orgId}/family', { params: { path: { orgId } } }), [orgId]);
  const [childId, setChildId] = useState<string>();
  useEffect(() => setChildId(window.localStorage.getItem(childKey(orgId)) ?? undefined), [orgId]);
  // Whoever is no longer theirs to act for is not in the list.
  const child = family.data?.children.find((c) => c.personId === childId);
  const personId = child?.personId;
  // A layout effect of the parent runs before the pages below make their first request.
  useLayoutEffect(() => {
    actFor(personId ? { orgId, personId } : undefined);
    return () => actFor(undefined);
  }, [orgId, personId]);

  if (!family.data) return family.error ? <LoadError error={family.error} onRetry={family.reload} /> : <Loading />;
  const { payer, children: ofMine } = family.data;
  return (
    <MemberContext.Provider value={{ ...gym, child, payer, mayPay: !child || !!payer?.isMe }}>
      {ofMine.length > 0 && (
        <div className={`mb-6 rounded-card border p-3 sm:p-4 ${child ? 'border-brand bg-brand/8' : 'border-border bg-surface'}`}>
          <div className="max-w-xs">
            <Select
              label="Show and book for"
              value={personId ?? ''}
              onChange={(event) => {
                const chosen = event.target.value;
                if (chosen) window.localStorage.setItem(childKey(orgId), chosen);
                else window.localStorage.removeItem(childKey(orgId));
                setChildId(chosen || undefined);
              }}
            >
              <option value="">{ownName} (me)</option>
              {ofMine.map((c) => (
                <option key={c.personId} value={c.personId}>
                  {c.firstName} {c.lastName}
                </option>
              ))}
            </Select>
          </div>
          {child && <p className="mt-2 text-sm">Everything below is about {child.firstName}, until you switch back.</p>}
        </div>
      )}
      <div key={personId ?? 'me'}>
        {codeOpen && (
          <section id="checkin-code" aria-label={child ? `${child.firstName}’s check-in code` : 'Check-in code'} className="oj-rise mb-6 rounded-card border border-border bg-surface p-4 sm:p-5">
            <div className="flex flex-wrap items-center justify-center gap-x-8 gap-y-4 sm:justify-start">
              <RotatingCode orgId={orgId} />
              <div className="max-w-xs space-y-3 text-center sm:text-left">
                <h2 className="font-display text-lg">{child ? `${child.firstName}’s check-in code` : 'Check-in code'}</h2>
                <p className="text-sm text-muted">Hold it up to the kiosk, or show it at the front desk, to check {child ? `${child.firstName} in` : 'in'}.</p>
                <Button small variant="secondary" onClick={onHideCode}>
                  Hide code
                </Button>
              </div>
            </div>
          </section>
        )}
        {children}
      </div>
    </MemberContext.Provider>
  );
}
