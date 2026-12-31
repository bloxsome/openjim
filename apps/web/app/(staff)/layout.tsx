'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, type Me } from '@/lib/api';
import { ConfirmEmailNotice, endSession } from '@/components/account';
import { ORG_STORAGE_KEY, StaffContext, type Staff } from '@/lib/session';
import { destinationsFor, groupsFor, shortcutsFor } from '@/lib/staff-nav';
import { GymTheme } from '@/components/gym-theme';
import { useUnreadConversations } from '@/components/inbox-count';
import { BottomBar, CommandBar, GroupedNav, SearchButton } from '@/components/staff-nav';
import { Button, ErrorNote, LinkButton, Loading, Modal } from '../ui';
import { SourceLink } from '../../components/source-link';

export default function StaffLayout({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [me, setMe] = useState<Me>();
  const [error, setError] = useState<string>();
  const [leaving, setLeaving] = useState(false);
  const [orgId, setOrgId] = useState<string>();
  const [menuOpen, setMenuOpen] = useState(false);
  const [searching, setSearching] = useState(false);

  const loadMe = useCallback(async () => {
    try {
      const { data, response } = await api.GET('/v1/me');
      if (response.status === 401 || !data) {
        if (response.status === 401) router.replace('/login');
        else setError('Could not load your account. Try again.');
        return;
      }
      if (data.memberships.length === 0 && data.memberOf.length > 0) {
        router.replace('/member');
        return;
      }
      setError(undefined);
      setMe(data);
    } catch {
      setError('Could not reach the server. Check your connection and try again.');
    }
  }, [router]);

  useEffect(() => {
    void loadMe();
  }, [loadMe]);

  useEffect(() => {
    setOrgId(window.localStorage.getItem(ORG_STORAGE_KEY) ?? undefined);
  }, []);

  useEffect(() => setMenuOpen(false), [pathname]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== 'k' || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
      event.preventDefault();
      // Search does not open on top of another dialog, whose work it would hide.
      setSearching((open) => (open ? false : document.querySelector('[role=dialog]') === null));
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  const membership = me?.memberships.find((m) => m.org.id === orgId) ?? me?.memberships[0];

  const staff = useMemo<Staff | null>(() => {
    if (!me || !membership) return null;
    const permissions = new Set(membership.permissions);
    return {
      me,
      membership,
      org: membership.org,
      orgId: membership.org.id,
      timezone: membership.timezone,
      can: (permission) => permissions.has(permission),
      reloadMe: loadMe,
    };
  }, [me, membership, loadMe]);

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
  if (!staff) {
    return (
      <main className="mx-auto max-w-md space-y-4 p-8">
        <h1 className="text-xl font-semibold">No gym on this account</h1>
        <p className="text-sm text-muted">
          You are signed in as {me.user.email}, but this account does not run a gym and is not a member of one. Ask your gym for its join link, or set up a
          gym of your own.
        </p>
        <div className="flex gap-2">
          <Button onClick={() => void signOut()}>Sign out</Button>
          <LinkButton href="/delete-account">Delete my account</LinkButton>
        </div>
      </main>
    );
  }

  return (
    <StaffContext.Provider value={staff}>
      <GymTheme color={staff.org.brandColor} />
      <Frame
        staff={staff}
        menuOpen={menuOpen}
        onMenu={setMenuOpen}
        searching={searching}
        onSearch={setSearching}
        onOrg={(id) => {
          window.localStorage.setItem(ORG_STORAGE_KEY, id);
          setOrgId(id);
          router.push('/');
        }}
        onSignOut={() => void signOut()}
      >
        {children}
      </Frame>
    </StaffContext.Provider>
  );
}

/** The navigation, search and the account corner around a page: beside it on a wide screen, in the bar at the bottom on a phone. */
function Frame({
  staff,
  menuOpen,
  onMenu,
  searching,
  onSearch,
  onOrg,
  onSignOut,
  children,
}: {
  staff: Staff;
  menuOpen: boolean;
  onMenu: (open: boolean) => void;
  searching: boolean;
  onSearch: (open: boolean) => void;
  onOrg: (orgId: string) => void;
  onSignOut: () => void;
  children: ReactNode;
}) {
  const { me } = staff;
  const pathname = usePathname();

  const viewer = { can: staff.can, coach: staff.membership.coach };
  const groups = groupsFor(viewer);
  const counts = { '/inbox': useUnreadConversations() };

  // The till needs the width of a tablet for itself, so there the navigation stays behind the menu button until the screen has room for both.
  const roomy = pathname === '/till';
  const beside = roomy ? 'xl:flex' : 'md:flex';

  const account = (
    <div className="space-y-3 text-sm">
      {me.memberships.length > 1 && (
        <label className="block text-xs font-medium text-muted">
          Gym
          <select
            className="mt-1 block w-full rounded-md border border-border bg-surface px-2 py-1.5 text-sm text-text"
            value={staff.orgId}
            onChange={(event) => onOrg(event.target.value)}
          >
            {me.memberships.map((m) => (
              <option key={m.org.id} value={m.org.id}>
                {m.org.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <div>
        <p className="truncate font-medium">{me.user.name}</p>
        <p className="truncate text-xs text-muted">{staff.membership.role.name}</p>
      </div>
      {me.memberOf.length > 0 && (
        <Link href="/member" className="block text-brand-ink underline">
          My membership
        </Link>
      )}
      <button type="button" onClick={onSignOut} className="text-muted underline hover:text-text">
        Sign out
      </button>
      <Link href="/delete-account" className="block w-fit text-muted underline hover:text-text">
        Delete my account
      </Link>
      <p className="text-xs">
        <SourceLink />
      </p>
    </div>
  );

  return (
    <>
      <a
        href="#main-content"
        className="sr-only rounded-lg bg-text text-sm font-semibold text-surface focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:px-3 focus:py-2 focus:outline-2 focus:outline-offset-2 focus:outline-brand-ink"
      >
        Skip to content
      </a>
      <div className={`min-h-screen ${beside}`}>
        {/* Phone: the gym and search on top; the areas are in the bar at the bottom. */}
        <header className={`sticky top-0 z-30 flex items-center gap-1 border-b border-border bg-surface py-1.5 pr-2 pl-4 ${roomy ? 'xl:hidden' : 'md:hidden'}`}>
          <span className="min-w-0 flex-1 truncate font-semibold">{staff.org.name}</span>
          <SearchButton compact onClick={() => onSearch(true)} />
          {roomy && (
            <button
              type="button"
              aria-haspopup="dialog"
              aria-expanded={menuOpen}
              onClick={() => onMenu(true)}
              className="min-h-11 rounded-lg border border-border px-3 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-ink"
            >
              Menu
            </button>
          )}
        </header>

        <aside className={`sticky top-0 hidden h-screen w-64 shrink-0 flex-col gap-4 border-r border-border bg-surface p-3 ${beside}`}>
          <div className="px-2.5 pt-1">
            <p className="text-xs font-medium tracking-wide text-muted uppercase">OpenJim</p>
            <p className="mt-1 font-semibold break-words">{staff.org.name}</p>
          </div>
          <SearchButton onClick={() => onSearch(true)} />
          <GroupedNav label="Main" groups={groups} pathname={pathname} counts={counts} />
          <div className="border-t border-border px-2.5 pt-3">{account}</div>
        </aside>

        <main
          id="main-content"
          tabIndex={-1}
          key={staff.orgId}
          className={`min-w-0 flex-1 px-4 outline-none ${roomy ? 'py-4' : 'pt-6 pb-24 sm:px-8 sm:pt-8 md:pb-8'}`}
        >
          <div className={`mx-auto ${roomy ? 'max-w-7xl' : 'max-w-5xl'}`}>
            {me.emailVerified === false && <ConfirmEmailNotice email={me.user.email} onConfirmed={() => void staff.reloadMe()} />}
            {children}
          </div>
        </main>
      </div>

      {!roomy && (
        <div className="md:hidden">
          <BottomBar areas={shortcutsFor(groups)} pathname={pathname} counts={counts} moreOpen={menuOpen} onMore={() => onMenu(true)} />
        </div>
      )}
      {menuOpen && (
        <Modal title="All areas" onClose={() => onMenu(false)}>
          <GroupedNav label="All areas" groups={groups} pathname={pathname} counts={counts} tiles />
          <div className="mt-3 border-t border-border pt-4">{account}</div>
        </Modal>
      )}
      {searching && (
        <CommandBar destinations={destinationsFor(viewer)} orgId={staff.orgId} searchPeople={staff.can('people.read')} onClose={() => onSearch(false)} />
      )}
    </>
  );
}
