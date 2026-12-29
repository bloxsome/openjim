'use client';

import { CalendarDays, CreditCard, Dumbbell, LogOut, MessageSquare, QrCode, UserRound, type LucideIcon } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useCallback, useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
import { ConfirmEmailNotice, endSession } from '@/components/account';
import { actFor, api, OFFLINE, type Me, type MemberOf, type MyConversationState, type MyFamily } from '@/lib/api';
import { useLoad, usePoll } from '@/lib/hooks';
import { MemberContext } from '@/lib/session';
import { Button, EmptyState, ErrorNote, LoadError, Loading, Select } from '../ui';
import { GymTheme } from '@/components/gym-theme';
import { RotatingCode } from '@/components/qr';
import { SectionNav } from '@/components/section-nav';
import { SourceLink } from '@/components/source-link';

const MEMBER_ORG_KEY = 'openjim.memberOrg';

/** The same places as the tabs of the mobile app. `also`: pages that belong to one without being it. */
const NAV = [
  { href: '/member', label: 'Schedule', icon: CalendarDays, also: ['/member/appointments'] },
  { href: '/member/workouts', label: 'Workouts', icon: Dumbbell, also: ['/member/records'] },
  { href: '/member/membership', label: 'Membership', icon: CreditCard, also: [] },
  { href: '/member/profile', label: 'Profile', icon: UserRound, also: [] },
] satisfies Array<{ href: string; label: string; icon: LucideIcon; also: string[] }>;

const MESSAGES = '/member/messages';

const TRAINING = [
  { href: '/member/workouts', label: 'Workouts' },
  { href: '/member/records', label: 'Records' },
];

export default function MemberLayout({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [me, setMe] = useState<Me>();
  const [error, setError] = useState<string>();
  const [leaving, setLeaving] = useState(false);
  const [chosen, setChosen] = useState<string>();
  const [codeOpen, setCodeOpen] = useState(false);
  const [messages, setMessages] = useState<MyConversationState>();

  const loadMe = useCallback(async () => {
    try {
      const { data, response } = await api.GET('/v1/me');
      if (response.status === 401) {
        const { pathname, search, hash } = window.location;
        return router.replace(`/login?next=${encodeURIComponent(pathname + search + hash)}`);
      }
      if (!data) return setError('Could not load your account. Try again.');
      if (data.memberOf.length === 0 && data.memberships.length > 0) return router.replace('/');
      setError(undefined);
      setMe(data);
    } catch {
      setError(OFFLINE);
    }
  }, [router]);

  useEffect(() => {
    // The mobile app opens these pages for one gym.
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
  // Another page is about something else than the code, which would push it down the screen.
  const linkTo = (item: (typeof NAV)[number]) => {
    const active = pathname === item.href || item.also.includes(pathname);
    return { active, link: { href: item.href, 'aria-current': active ? (pathname === item.href ? ('page' as const) : true) : undefined, onClick: () => setCodeOpen(false) } };
  };
  const training = TRAINING.find((section) => section.href === pathname);
  const toggleCode = () => {
    setCodeOpen((open) => !open);
    // The code opens at the top of the page, wherever the page was scrolled to.
    window.scrollTo({ top: 0 });
  };

  return (
    <div className="min-h-dvh">
      <GymTheme color={gym?.brandColor} />
      <a href="#content" className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-brand focus:px-3 focus:py-2 focus:text-brand-text">
        Skip to the page
      </a>
      <header className="sticky top-0 z-30 border-b border-border bg-background/85 backdrop-blur-md">
        <div className="mx-auto flex max-w-5xl items-center gap-3 px-4 py-2.5">
          <span aria-hidden className="grid h-8 w-8 shrink-0 place-items-center rounded-md bg-brand text-brand-text">
            <Dumbbell size={18} strokeWidth={2.25} />
          </span>
          <h1 className="font-display min-w-0 flex-1 truncate text-lg leading-tight lg:max-w-64 lg:flex-initial">{gym?.orgName ?? 'OpenJim'}</h1>
          {gym && (
            <nav aria-label="Member" className="hidden shrink-0 grow gap-1 lg:flex">
              {NAV.map((item) => {
                const { active, link } = linkTo(item);
                return (
                  <Link
                    key={item.href}
                    {...link}
                    className={`flex min-h-9 items-center rounded-md px-3 text-sm font-semibold whitespace-nowrap transition-colors coarse:min-h-11 ${
                      active ? 'bg-brand-soft text-brand-ink' : 'text-muted hover:bg-sunken hover:text-text'
                    }`}
                  >
                    {item.label}
                  </Link>
                );
              })}
            </nav>
          )}
          {gym && (
            <span className="hidden shrink-0 lg:block">
              <Button small variant={codeOpen ? 'secondary' : 'primary'} aria-expanded={codeOpen} aria-controls="checkin-code" onClick={toggleCode}>
                <QrCode aria-hidden size={16} strokeWidth={1.75} />
                {codeOpen ? 'Hide code' : 'Show code'}
              </Button>
            </span>
          )}
          {gym && (messages?.open || messages?.started || pathname === MESSAGES) && (
            <Link
              href={MESSAGES}
              aria-current={pathname === MESSAGES ? 'page' : undefined}
              onClick={() => setCodeOpen(false)}
              className={`relative inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-md px-2 text-sm font-semibold transition-colors coarse:min-h-11 coarse:min-w-11 coarse:justify-center ${
                pathname === MESSAGES ? 'bg-brand-soft text-brand-ink' : 'text-muted hover:bg-sunken hover:text-text'
              }`}
            >
              <span className="relative">
                <MessageSquare aria-hidden size={18} strokeWidth={1.75} />
                {messages?.unread && pathname !== MESSAGES && <span aria-hidden className="absolute -top-1 -right-1 h-2.5 w-2.5 rounded-full border-2 border-background bg-brand-ink" />}
              </span>
              <span className="max-sm:sr-only">Messages</span>
              {messages?.unread && pathname !== MESSAGES && <span className="sr-only">new</span>}
            </Link>
          )}
          <button
            type="button"
            onClick={() => void signOut()}
            className="inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-md px-2 text-sm font-semibold text-muted transition-colors hover:bg-sunken hover:text-text coarse:min-h-11"
          >
            <LogOut aria-hidden size={16} strokeWidth={1.75} />
            Sign out
          </button>
        </div>
      </header>

      <main id="content" className="mx-auto max-w-5xl px-4 pt-5 pb-28 sm:pt-8 lg:pb-12">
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
          <Member key={gym.orgId} gym={gym} ownName={me.user.name} codeOpen={codeOpen} onHideCode={() => setCodeOpen(false)} onMessages={setMessages}>
            {training && <SectionNav label="Training" sections={TRAINING} current={training} />}
            {children}
          </Member>
        ) : (
          <EmptyState title="You are not a member of a gym yet">Ask your gym for its join link and sign up there with this email address.</EmptyState>
        )}

        <footer className="mt-10 flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-border pt-4 text-sm text-muted">
          <p className="min-w-0 break-words">Signed in as {me.user.name}</p>
          {me.memberships.length > 0 && (
            <Link href="/" className="font-semibold text-brand-ink underline">
              Staff console
            </Link>
          )}
          <span className="sm:ml-auto">
            <SourceLink />
          </span>
        </footer>
      </main>

      {/* Where the header has no room for them: the pages under the thumb, with the code for the door in the middle. */}
      {gym && (
        <nav aria-label="Member" className="fixed inset-x-0 bottom-0 z-40 flex border-t border-border bg-surface/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-md lg:hidden">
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
            <span className={codeOpen ? 'text-text' : 'text-brand-ink'}>Code</span>
          </button>
          {NAV.slice(2).map(tab)}
        </nav>
      )}
    </div>
  );

  function tab(item: (typeof NAV)[number]) {
    const { active, link } = linkTo(item);
    return (
      <Link
        key={item.href}
        {...link}
        className={`flex min-h-14 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 text-[0.6875rem] font-semibold tracking-tight -outline-offset-2 ${active ? 'text-brand-ink' : 'text-muted'}`}
      >
        <item.icon aria-hidden size={20} strokeWidth={active ? 2.25 : 1.75} />
        <span className="max-w-full truncate">{item.label}</span>
      </Link>
    );
  }
}

const childKey = (orgId: string) => `openjim.memberChild.${orgId}`;

/** The pages of one gym: about the member, or about a child of theirs whom they switch to. */
function Member({
  gym,
  ownName,
  codeOpen,
  onHideCode,
  onMessages,
  children,
}: {
  gym: MemberOf;
  ownName: string;
  codeOpen: boolean;
  onHideCode: () => void;
  /** Whether they can write to the gym here, for the link to it in the header. */
  onMessages: (state: MyConversationState | undefined) => void;
  children: ReactNode;
}) {
  const pathname = usePathname();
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
    return () => actFor();
  }, [orgId, personId]);

  const loaded = family.data;
  // Not before it is known whom the page is about. Read again on every page, so that what was read there no longer counts as new.
  const messages = useLoad<MyConversationState>(loaded ? () => api.GET('/v1/my/orgs/{orgId}/conversation/state', { params: { path: { orgId } } }) : null, [orgId, personId, pathname]);
  usePoll(!!loaded, messages, 30_000);
  const state = messages.data;
  useEffect(() => {
    onMessages(state);
    return () => onMessages(undefined);
  }, [state, onMessages]);
  const pages = useMemo(() => loaded && { ...gym, child, payer: loaded.payer, mayPay: !child || !!loaded.payer?.isMe }, [gym, child, loaded]);

  if (!loaded || !pages) return family.error ? <LoadError error={family.error} onRetry={family.reload} /> : <Loading />;
  const ofMine = loaded.children;
  return (
    <MemberContext.Provider value={pages}>
      {ofMine.length > 0 && (
        <div className={`mb-6 rounded-xl border p-3 sm:p-4 ${child ? 'border-brand-ink bg-brand-soft' : 'border-border bg-surface'}`}>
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
          <section id="checkin-code" aria-label={child ? `${child.firstName}’s check-in code` : 'Check-in code'} className="oj-rise mb-6 rounded-xl border border-border bg-surface p-4 sm:p-5">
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
