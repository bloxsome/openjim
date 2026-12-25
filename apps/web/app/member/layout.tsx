'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useCallback, useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
import { ConfirmEmailNotice, endSession } from '@/components/account';
import { actFor, api, OFFLINE, type Me, type MemberOf, type MyFamily } from '@/lib/api';
import { useLoad } from '@/lib/hooks';
import { MemberContext } from '@/lib/session';
import { Button, EmptyState, ErrorNote, LoadError, Loading, Select } from '../ui';
import { SourceFooter } from '../../components/source-link';

const MEMBER_ORG_KEY = 'openjim.memberOrg';

const NAV = [
  { href: '/member', label: 'Home' },
  { href: '/member/appointments', label: 'Appointments' },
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

  const loadMe = useCallback(async () => {
    try {
      const { data, response } = await api.GET('/v1/me');
      if (response.status === 401) return router.replace('/login');
      if (!data) return setError('Could not load your account. Try again.');
      if (data.memberOf.length === 0 && data.memberships.length > 0) return router.replace('/');
      setError(undefined);
      setMe(data);
    } catch {
      setError(OFFLINE);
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

  return (
    <main className="mx-auto max-w-3xl px-4 py-6 sm:py-10">
      <header className="mb-6 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-medium tracking-wide text-muted uppercase">Member</p>
          <h1 className="text-2xl font-semibold break-words">{gym?.orgName ?? 'OpenJim'}</h1>
          <p className="text-sm text-muted">Signed in as {me.user.name}</p>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-sm">
          {me.memberships.length > 0 && (
            <Link href="/" className="text-brand-ink underline">
              Staff console
            </Link>
          )}
          <button type="button" onClick={() => void signOut()} className="text-muted underline hover:text-text">
            Sign out
          </button>
        </div>
      </header>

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
        <Member key={gym.orgId} gym={gym} ownName={me.user.name}>
          <nav aria-label="Member" className="mb-6 flex gap-1 overflow-x-auto border-b border-border">
            {NAV.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                aria-current={pathname === item.href ? 'page' : undefined}
                className={`-mb-px whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium focus-visible:outline-2 focus-visible:outline-brand-ink ${
                  pathname === item.href ? 'border-brand-ink text-brand-ink' : 'border-transparent text-muted hover:text-text'
                }`}
              >
                {item.label}
              </Link>
            ))}
          </nav>
          {children}
        </Member>
      ) : (
        <EmptyState title="You are not a member of a gym yet">Ask your gym for its join link and sign up there with this email address.</EmptyState>
      )}
      <SourceFooter />
    </main>
  );
}

const childKey = (orgId: string) => `openjim.memberChild.${orgId}`;

/** The pages of one gym: about the member, or about a child of theirs whom they switch to. */
function Member({ gym, ownName, children }: { gym: MemberOf; ownName: string; children: ReactNode }) {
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
  const pages = useMemo(() => loaded && { ...gym, child, payer: loaded.payer, mayPay: !child || !!loaded.payer?.isMe }, [gym, child, loaded]);

  if (!loaded || !pages) return family.error ? <LoadError error={family.error} onRetry={family.reload} /> : <Loading />;
  const ofMine = loaded.children;
  return (
    <MemberContext.Provider value={pages}>
      {ofMine.length > 0 && (
        <div className={`mb-6 rounded-lg border p-3 ${child ? 'border-brand-ink bg-brand-soft' : 'border-border'}`}>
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
      <div key={personId ?? 'me'}>{children}</div>
    </MemberContext.Provider>
  );
}
