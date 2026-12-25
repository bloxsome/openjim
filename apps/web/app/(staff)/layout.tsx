'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, type Me } from '@/lib/api';
import { ConfirmEmailNotice, endSession } from '@/components/account';
import { ORG_STORAGE_KEY, StaffContext, type Staff } from '@/lib/session';
import { Button, ErrorNote, Loading } from '../ui';
import { SourceLink } from '../../components/source-link';

/** Shown to holders of any of `permissions` and, with `coach`, to coaches; with neither, to everybody. */
const NAV: Array<{ href: string; label: string; permissions?: string[]; coach?: boolean }> = [
  { href: '/', label: 'Dashboard' },
  { href: '/front-desk', label: 'Front desk', permissions: ['attendance.manage'] },
  { href: '/till', label: 'Till', permissions: ['retail.sell'] },
  { href: '/coaching', label: 'My schedule', coach: true },
  { href: '/people', label: 'People', permissions: ['people.read'] },
  { href: '/leads', label: 'Leads', permissions: ['people.read'] },
  { href: '/schedule', label: 'Schedule' },
  { href: '/appointments', label: 'Appointments', permissions: ['appointment.manage'], coach: true },
  { href: '/coaches', label: 'Coaches', permissions: ['coach.manage', 'payroll.read'] },
  { href: '/workouts', label: 'Workouts' },
  { href: '/plans', label: 'Plans' },
  { href: '/billing', label: 'Billing', permissions: ['billing.read'] },
  { href: '/shop', label: 'Shop', permissions: ['retail.sell'] },
  { href: '/reports', label: 'Reports', permissions: ['report.read', 'report.money'] },
  { href: '/waivers', label: 'Waivers' },
  { href: '/messages', label: 'Messages', permissions: ['message.read'] },
  { href: '/settings', label: 'Settings' },
];

export default function StaffLayout({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [me, setMe] = useState<Me>();
  const [error, setError] = useState<string>();
  const [leaving, setLeaving] = useState(false);
  const [orgId, setOrgId] = useState<string>();
  const [menuOpen, setMenuOpen] = useState(false);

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
        </div>
      </main>
    );
  }

  return (
    <StaffContext.Provider value={staff}>
      <Frame
        staff={staff}
        menuOpen={menuOpen}
        onMenu={setMenuOpen}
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

/** The navigation and the account corner around a page: beside it on a wide screen, behind the menu button on a phone. */
function Frame({
  staff,
  menuOpen,
  onMenu,
  onOrg,
  onSignOut,
  children,
}: {
  staff: Staff;
  menuOpen: boolean;
  onMenu: (open: boolean) => void;
  onOrg: (orgId: string) => void;
  onSignOut: () => void;
  children: ReactNode;
}) {
  const { me } = staff;
  const pathname = usePathname();

  const items = NAV.filter((item) => (item.coach && staff.membership.coach) || item.permissions?.some(staff.can) || (!item.coach && !item.permissions));
  const isActive = (href: string) => (href === '/' ? pathname === '/' : pathname === href || pathname.startsWith(`${href}/`));

  // The till needs the width of a tablet for itself, so there the navigation stays behind the menu button.
  const roomy = pathname === '/till';

  const nav = (
    <nav aria-label="Main" className="flex flex-col gap-1">
      {items.map((item) => (
        <Link
          key={item.href}
          href={item.href}
          aria-current={isActive(item.href) ? 'page' : undefined}
          className={`rounded-md px-3 py-2 text-sm font-medium ${
            isActive(item.href) ? 'bg-brand/10 text-brand' : 'text-text hover:bg-background'
          }`}
        >
          {item.label}
        </Link>
      ))}
    </nav>
  );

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
        <Link href="/member" className="block text-brand underline">
          My membership
        </Link>
      )}
      <button type="button" onClick={onSignOut} className="text-muted underline hover:text-text">
        Sign out
      </button>
      <p className="text-xs">
        <SourceLink />
      </p>
    </div>
  );

  return (
    <div className={`min-h-screen ${roomy ? '' : 'md:flex'}`}>
      {/* Phone: top bar with a menu that opens the same navigation. */}
      <div className={`sticky top-0 z-30 flex items-center justify-between border-b border-border bg-surface px-4 py-3 ${roomy ? '' : 'md:hidden'}`}>
        <span className="truncate font-semibold">{staff.org.name}</span>
        <button
          type="button"
          aria-expanded={menuOpen}
          aria-controls="mobile-menu"
          onClick={() => onMenu(!menuOpen)}
          className="rounded-md border border-border px-3 py-1.5 text-sm font-medium"
        >
          {menuOpen ? 'Close' : 'Menu'}
        </button>
      </div>
      {menuOpen && (
        <div id="mobile-menu" className={`space-y-4 border-b border-border bg-surface px-4 py-4 ${roomy ? '' : 'md:hidden'}`}>
          {nav}
          <div className="border-t border-border pt-4">{account}</div>
        </div>
      )}

      <aside className={`sticky top-0 hidden h-screen w-56 shrink-0 flex-col justify-between border-r border-border bg-surface p-4 ${roomy ? '' : 'md:flex'}`}>
        <div className="space-y-6">
          <div>
            <p className="text-xs font-medium tracking-wide text-muted uppercase">OpenJim</p>
            <p className="mt-1 font-semibold break-words">{staff.org.name}</p>
          </div>
          {nav}
        </div>
        {account}
      </aside>

      <main key={staff.orgId} className={`min-w-0 flex-1 px-4 ${roomy ? 'py-4' : 'py-6 sm:px-8 sm:py-8'}`}>
        <div className={`mx-auto ${roomy ? 'max-w-7xl' : 'max-w-5xl'}`}>
          {me.emailVerified === false && <ConfirmEmailNotice email={me.user.email} onConfirmed={() => void staff.reloadMe()} />}
          {children}
        </div>
      </main>
    </div>
  );
}
