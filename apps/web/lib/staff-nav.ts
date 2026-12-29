/** The areas of the staff console: where each sits in the navigation, who sees it, and what search finds inside it. */

export type IconName =
  | 'dashboard'
  | 'front-desk'
  | 'till'
  | 'my-schedule'
  | 'inbox'
  | 'people'
  | 'leads'
  | 'waivers'
  | 'messages'
  | 'schedule'
  | 'appointments'
  | 'workouts'
  | 'coaches'
  | 'plans'
  | 'billing'
  | 'shop'
  | 'reports'
  | 'settings';

interface Access {
  /** Shown to holders of any of these and, with `coach`, to coaches; with neither, to everybody. */
  permissions?: string[];
  coach?: boolean;
}

/** A page or a starting point inside an area. Without access rules of its own it follows its area. */
export interface Inside extends Access {
  href: string;
  label: string;
}

export interface Area extends Access {
  href: string;
  label: string;
  icon: IconName;
  pages?: Inside[];
  actions?: Inside[];
}

export interface Group {
  label: string;
  areas: Area[];
}

export const GROUPS: Group[] = [
  {
    label: 'Today',
    areas: [
      { href: '/', label: 'Dashboard', icon: 'dashboard' },
      {
        href: '/front-desk',
        label: 'Front desk',
        icon: 'front-desk',
        permissions: ['attendance.manage'],
        actions: [{ href: '/front-desk', label: 'Check a member in' }],
      },
      { href: '/till', label: 'Till', icon: 'till', permissions: ['retail.sell'] },
      { href: '/coaching', label: 'My schedule', icon: 'my-schedule', coach: true },
      { href: '/inbox', label: 'Inbox', icon: 'inbox', permissions: ['inbox.read'] },
    ],
  },
  {
    label: 'Members',
    areas: [
      { href: '/people', label: 'People', icon: 'people', permissions: ['people.read'] },
      { href: '/leads', label: 'Leads', icon: 'leads', permissions: ['people.read'] },
      { href: '/waivers', label: 'Waivers', icon: 'waivers' },
      {
        href: '/messages',
        label: 'Messages',
        icon: 'messages',
        permissions: ['message.read'],
        pages: [
          { href: '/messages/broadcasts', label: 'Broadcasts' },
          { href: '/messages/automations', label: 'Automations' },
          { href: '/messages/templates', label: 'Templates' },
        ],
        actions: [{ href: '/messages/broadcasts/new', label: 'Write a broadcast', permissions: ['message.send'] }],
      },
    ],
  },
  {
    label: 'Classes and coaching',
    areas: [
      { href: '/schedule', label: 'Schedule', icon: 'schedule' },
      { href: '/appointments', label: 'Appointments', icon: 'appointments', permissions: ['appointment.manage'], coach: true },
      {
        href: '/workouts',
        label: 'Workouts',
        icon: 'workouts',
        pages: [
          { href: '/workouts/benchmarks', label: 'Benchmarks' },
          { href: '/workouts/movements', label: 'Movements' },
          { href: '/workouts/programs', label: 'Programs' },
          { href: '/workouts/settings', label: 'Workout settings' },
        ],
      },
      { href: '/coaches', label: 'Coaches', icon: 'coaches', permissions: ['coach.manage', 'payroll.read'] },
    ],
  },
  {
    label: 'Business',
    areas: [
      { href: '/plans', label: 'Plans', icon: 'plans' },
      { href: '/billing', label: 'Billing', icon: 'billing', permissions: ['billing.read'] },
      {
        href: '/shop',
        label: 'Shop',
        icon: 'shop',
        permissions: ['retail.sell'],
        pages: [
          { href: '/shop/products', label: 'Products', permissions: ['retail.manage'] },
          { href: '/shop/stock', label: 'Stock history', permissions: ['retail.manage'] },
          { href: '/shop/stocktakes', label: 'Stocktakes', permissions: ['retail.manage'] },
        ],
      },
      { href: '/reports', label: 'Reports', icon: 'reports', permissions: ['report.read', 'report.money'] },
    ],
  },
];

/** Kept apart from the groups: it closes the list on a wide screen and sits by the account on a phone. */
export const SETTINGS: Area = { href: '/settings', label: 'Settings', icon: 'settings' };

export interface Viewer {
  can: (permission: string) => boolean;
  coach: boolean;
}

const sees = (viewer: Viewer, item: Access) =>
  (item.coach === true && viewer.coach) || item.permissions?.some(viewer.can) === true || (!item.coach && !item.permissions);

/** The groups as one person sees them. A group with nothing left in it is dropped. */
export function groupsFor(viewer: Viewer): Group[] {
  return GROUPS.map((group) => ({ ...group, areas: group.areas.filter((area) => sees(viewer, area)) })).filter((group) => group.areas.length > 0);
}

export const isActive = (href: string, pathname: string) => (href === '/' ? pathname === '/' : pathname === href || pathname.startsWith(`${href}/`));

/** A phone's bar has room for four areas. These come first, in this order, for whoever may open them. */
const SHORTCUTS = ['/', '/front-desk', '/coaching', '/schedule', '/inbox', '/people', '/till'];

export function shortcutsFor(groups: Group[]): Area[] {
  const areas = groups.flatMap((group) => group.areas);
  const preferred = SHORTCUTS.flatMap((href) => areas.find((area) => area.href === href) ?? []);
  return [...preferred, ...areas.filter((area) => !preferred.includes(area))].slice(0, 4);
}

export interface Destination {
  kind: 'page' | 'action';
  href: string;
  label: string;
  /** The area a page or an action belongs to; an area itself has none. */
  within?: string;
  icon: IconName;
}

/** Everything search can open for one person: the areas, the pages inside them, and the starting points. */
export function destinationsFor(viewer: Viewer): Destination[] {
  const areas = [...groupsFor(viewer).flatMap((group) => group.areas), SETTINGS];
  const inside = (area: Area, kind: Destination['kind'], items: Inside[] = []) =>
    items
      .filter((item) => (item.permissions || item.coach ? sees(viewer, item) : true))
      .map((item): Destination => ({ kind, href: item.href, label: item.label, within: area.label, icon: area.icon }));
  return [
    ...areas.flatMap((area) => [{ kind: 'page' as const, href: area.href, label: area.label, icon: area.icon }, ...inside(area, 'page', area.pages)]),
    ...areas.flatMap((area) => inside(area, 'action', area.actions)),
  ];
}

/**
 * What a search for `query` finds, best first: every word typed must begin a word of the label or of its area.
 * Labels that match come before those found by their area, so "shop" lists Shop above its pages.
 * With nothing typed, the areas themselves are offered.
 */
export function findDestinations(destinations: Destination[], query: string): Destination[] {
  const typed = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (typed.length === 0) return destinations.filter((d) => d.kind === 'page' && !d.within);
  const begins = (text: string, word: string) => text.toLowerCase().split(/\s+/).some((part) => part.startsWith(word));
  const rank = (d: Destination) => {
    if (typed.every((word) => begins(d.label, word))) return 0;
    if (typed.every((word) => begins(d.label, word) || begins(d.within ?? '', word))) return 1;
    return undefined;
  };
  return destinations
    .flatMap((d) => {
      const r = rank(d);
      return r === undefined ? [] : [{ d, r }];
    })
    .sort((a, b) => a.r - b.r)
    .map(({ d }) => d);
}
