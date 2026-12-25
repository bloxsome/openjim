'use client';

import {
  CalendarClock,
  CalendarDays,
  ChartNoAxesColumn,
  ClipboardList,
  Dumbbell,
  FileSignature,
  LayoutDashboard,
  Menu,
  MessageSquare,
  Receipt,
  ScanLine,
  Settings,
  ShoppingBasket,
  Store,
  Tags,
  Timer,
  UserPlus,
  Users,
  X,
  type LucideIcon,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, type Me } from '@/lib/api';
import { ConfirmEmailNotice, endSession } from '@/components/account';
import { ORG_STORAGE_KEY, StaffContext, type Staff } from '@/lib/session';
import { CommandPalette, THEMES, useTheme } from '@/components/command-palette';
import { Avatar, Button, ErrorNote, Loading } from '../ui';
import { SourceLink } from '../../components/source-link';

type Item = { href: string; label: string; icon: LucideIcon; permissions?: string[]; coach?: boolean };

/**
 * Grouped by how often the work comes up: the day's work first, setup last.
 * An item is shown to holders of any of `permissions` and, with `coach`, to coaches; with neither, to everybody.
 */
const NAV: Array<{ group: string; items: Item[] }> = [
  {
    group: 'Today',
    items: [
      { href: '/', label: 'Dashboard', icon: LayoutDashboard },
      { href: '/front-desk', label: 'Front desk', icon: ScanLine, permissions: ['attendance.manage'] },
      { href: '/till', label: 'Till', icon: ShoppingBasket, permissions: ['retail.sell'] },
      { href: '/coaching', label: 'My schedule', icon: ClipboardList, coach: true },
    ],
  },
  {
    group: 'Members',
    items: [
      { href: '/people', label: 'People', icon: Users, permissions: ['people.read'] },
      { href: '/leads', label: 'Leads', icon: UserPlus, permissions: ['people.read'] },
      { href: '/messages', label: 'Messages', icon: MessageSquare, permissions: ['message.read'] },
    ],
  },
  {
    group: 'Schedule',
    items: [
      { href: '/schedule', label: 'Schedule', icon: CalendarDays },
      { href: '/appointments', label: 'Appointments', icon: CalendarClock, permissions: ['appointment.manage'], coach: true },
      { href: '/workouts', label: 'Workouts', icon: Dumbbell },
    ],
  },
  {
    group: 'Money',
    items: [
      { href: '/billing', label: 'Billing', icon: Receipt, permissions: ['billing.read'] },
      { href: '/shop', label: 'Shop', icon: Store, permissions: ['retail.sell'] },
      { href: '/reports', label: 'Reports', icon: ChartNoAxesColumn, permissions: ['report.read', 'report.money'] },
    ],
  },
  {
    group: 'Setup',
    items: [
      { href: '/plans', label: 'Plans', icon: Tags },
      { href: '/coaches', label: 'Coaches', icon: Timer, permissions: ['coach.manage', 'payroll.read'] },
      { href: '/waivers', label: 'Waivers', icon: FileSignature },
      { href: '/settings', label: 'Settings', icon: Settings },
    ],
  },
];

/** What a thumb reaches first on a phone; everything else is behind Menu. */
const QUICK = ['/', '/front-desk', '/coaching', '/schedule', '/people'];

export default function StaffLayout({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [me, setMe] = useState<Me>();
  const [error, setError] = useState<string>();
  const [leaving, setLeaving] = useState(false);
  const [orgId, setOrgId] = useState<string>();
  const [menuOpen, setMenuOpen] = useState(false);
  const [theme, setTheme] = useTheme();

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

  const allowed = (item: Item) => (item.coach && staff.membership.coach) || item.permissions?.some(staff.can) || (!item.coach && !item.permissions);
  const groups = NAV.map((g) => ({ ...g, items: g.items.filter(allowed) })).filter((g) => g.items.length > 0);
  const items = groups.flatMap((g) => g.items);
  const isActive = (href: string) => (href === '/' ? pathname === '/' : pathname === href || pathname.startsWith(`${href}/`));
  const quick = QUICK.flatMap((href) => items.filter((item) => item.href === href)).slice(0, 4);
  const destinations = groups.flatMap((g) => g.items.map((item) => ({ href: item.href, label: item.label, group: g.group })));

  // The till needs the width of a tablet for itself, so there the navigation stays behind the menu button.
  const roomy = pathname === '/till';

  const nav = (
    <nav aria-label="Main" className="space-y-5">
      {groups.map((g) => (
        <div key={g.group}>
          <p className="mb-1 px-3 text-xs font-semibold text-rail-muted">{g.group}</p>
          <ul className="space-y-0.5">
            {g.items.map((item) => {
              const active = isActive(item.href);
              return (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    aria-current={active ? 'page' : undefined}
                    className={`flex min-h-9 items-center gap-3 rounded-control px-3 py-1.5 text-sm font-medium transition-colors -outline-offset-2 coarse:min-h-11 ${
                      active ? 'bg-rail-text/12 font-semibold text-rail-text' : 'text-rail-text/78 hover:bg-rail-text/8 hover:text-rail-text'
                    }`}
                  >
                    <item.icon aria-hidden size={17} strokeWidth={active ? 2.25 : 1.75} className={active ? 'text-accent' : 'text-rail-muted'} />
                    {item.label}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );

  const account = (
    <div className="space-y-3 text-sm text-rail-text">
      {me.memberships.length > 1 && (
        <label className="block text-xs font-semibold text-rail-muted">
          Gym
          <select
            className="mt-1 block min-h-9 w-full rounded-control border border-rail-text/20 bg-rail px-2 py-1.5 text-sm text-rail-text coarse:min-h-11"
            value={staff.orgId}
            onChange={(event) => {
              window.localStorage.setItem(ORG_STORAGE_KEY, event.target.value);
              setOrgId(event.target.value);
              router.push('/');
            }}
          >
            {me.memberships.map((m) => (
              <option key={m.org.id} value={m.org.id}>
                {m.org.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="flex items-center gap-2.5">
        <Avatar name={me.user.name} size="sm" />
        <div className="min-w-0">
          <p className="truncate font-semibold">{me.user.name}</p>
          <p className="truncate text-xs text-rail-muted">{staff.membership.role.name}</p>
        </div>
      </div>
      <label className="flex items-center justify-between gap-2 text-xs font-semibold text-rail-muted">
        Appearance
        <select
          value={theme}
          onChange={(event) => setTheme(event.target.value as (typeof THEMES)[number])}
          className="min-h-8 rounded-control border border-rail-text/20 bg-rail px-2 text-xs text-rail-text coarse:min-h-11"
        >
          <option value="system">Same as device</option>
          <option value="light">Light</option>
          <option value="dark">Dark</option>
        </select>
      </label>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
        {me.memberOf.length > 0 && (
          <Link href="/member" className="font-semibold text-rail-text underline">
            My membership
          </Link>
        )}
        <button type="button" onClick={() => void signOut()} className="text-rail-muted underline hover:text-rail-text">
          Sign out
        </button>
        <span className="[&_a]:text-rail-muted [&_a:hover]:text-rail-text">
          <SourceLink />
        </span>
      </div>
    </div>
  );

  const brand = (
    <div className="flex items-center gap-2.5">
      <span aria-hidden className="grid h-8 w-8 shrink-0 place-items-center rounded-control bg-accent text-accent-text">
        <Dumbbell size={18} strokeWidth={2.25} />
      </span>
      <div className="min-w-0">
        <p className="font-display truncate text-base leading-tight text-rail-text">{staff.org.name}</p>
        <p className="text-xs text-rail-muted">OpenJim</p>
      </div>
    </div>
  );

  return (
    <StaffContext.Provider value={staff}>
      <a href="#content" className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-control focus:bg-brand focus:px-3 focus:py-2 focus:text-brand-text">
        Skip to the page
      </a>
      <div className={`min-h-dvh ${roomy ? '' : 'lg:flex'}`}>
        <aside className={`sticky top-0 hidden h-dvh w-60 shrink-0 flex-col gap-5 bg-rail p-4 ${roomy ? '' : 'lg:flex'}`}>
          {brand}
          <div className="-mx-2 min-h-0 flex-1 overflow-y-auto px-2 [scrollbar-width:thin]">{nav}</div>
          <div className="border-t border-rail-text/12 pt-4">{account}</div>
        </aside>

        <div className="min-w-0 flex-1">
          {/* Search is on every screen; below the desktop width the gym's name and the menu sit beside it. */}
          <div className="sticky top-0 z-30 flex items-center gap-3 border-b border-border bg-background/85 px-4 py-2.5 backdrop-blur-md sm:px-8">
            <span className={`font-display min-w-0 shrink truncate text-base ${roomy ? '' : 'lg:hidden'}`}>{staff.org.name}</span>
            <div className="flex min-w-0 flex-1 justify-end lg:justify-start">
              <CommandPalette orgId={staff.orgId} destinations={destinations} searchPeople={staff.can('people.read')} />
            </div>
            <button
              type="button"
              aria-expanded={menuOpen}
              aria-controls="mobile-menu"
              onClick={() => setMenuOpen((open) => !open)}
              className={`hidden min-h-10 shrink-0 items-center gap-2 rounded-control border border-border-strong bg-surface px-3 text-sm font-semibold coarse:min-h-11 ${roomy ? 'inline-flex' : 'hidden sm:inline-flex lg:hidden'}`}
            >
              {menuOpen ? <X aria-hidden size={16} /> : <Menu aria-hidden size={16} />}
              {menuOpen ? 'Close' : 'Menu'}
            </button>
          </div>

          {menuOpen && (
            <div id="mobile-menu" className={`oj-fade fixed inset-x-0 top-0 bottom-0 z-40 space-y-6 overflow-y-auto overscroll-contain bg-rail p-4 pb-28 sm:pb-6 ${roomy ? '' : 'lg:hidden'}`}>
              <div className="flex items-center justify-between gap-3">
                {brand}
                <button
                  type="button"
                  onClick={() => setMenuOpen(false)}
                  aria-label="Close menu"
                  className="grid h-11 w-11 shrink-0 place-items-center rounded-control text-rail-text hover:bg-rail-text/10"
                >
                  <X aria-hidden size={20} />
                </button>
              </div>
              {nav}
              <div className="border-t border-rail-text/12 pt-4">{account}</div>
            </div>
          )}

          <main id="content" key={staff.orgId} className={`min-w-0 px-4 ${roomy ? 'py-4' : 'py-6 pb-28 sm:px-8 sm:py-8'}`}>
            <div className={`mx-auto ${roomy ? 'max-w-7xl' : 'max-w-6xl'}`}>
              {me.emailVerified === false && <ConfirmEmailNotice email={me.user.email} onConfirmed={() => void loadMe()} />}
              {children}
            </div>
          </main>
        </div>

        {/* Phone: the day's destinations under the thumb, the rest behind Menu. */}
        <nav aria-label="Quick" className={`fixed inset-x-0 bottom-0 z-40 border-t border-border bg-surface/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-md sm:hidden ${roomy ? 'hidden' : 'flex'}`}>
          {quick.map((item) => {
            const active = isActive(item.href) && !menuOpen;
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? 'page' : undefined}
                onClick={() => setMenuOpen(false)}
                className={`flex min-h-14 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 px-1 text-[0.6875rem] font-semibold -outline-offset-2 ${active ? 'text-brand' : 'text-muted'}`}
              >
                <item.icon aria-hidden size={20} strokeWidth={active ? 2.25 : 1.75} />
                <span className="max-w-full truncate">{item.label}</span>
              </Link>
            );
          })}
          <button
            type="button"
            aria-expanded={menuOpen}
            aria-controls="mobile-menu"
            onClick={() => setMenuOpen((open) => !open)}
            className={`flex min-h-14 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 px-1 text-[0.6875rem] font-semibold -outline-offset-2 ${menuOpen ? 'text-brand' : 'text-muted'}`}
          >
            {menuOpen ? <X aria-hidden size={20} /> : <Menu aria-hidden size={20} />}
            {menuOpen ? 'Close' : 'Menu'}
          </button>
        </nav>
      </div>
    </StaffContext.Provider>
  );
}
