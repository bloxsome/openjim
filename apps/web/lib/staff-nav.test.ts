import { describe, expect, it } from 'vitest';
import { destinationsFor, findDestinations, groupsFor, isActive, shortcutsFor, type Viewer } from './staff-nav';

const viewer = (permissions: string[], coach = false): Viewer => ({ can: (p) => permissions.includes(p), coach });
const labels = (items: Array<{ label: string }>) => items.map((item) => item.label);
const owner = viewer([
  'attendance.manage',
  'retail.sell',
  'retail.manage',
  'people.read',
  'appointment.manage',
  'coach.manage',
  'billing.read',
  'report.read',
  'message.read',
  'message.send',
]);

describe('groupsFor', () => {
  it('shows someone without permissions only what everybody sees', () => {
    const groups = groupsFor(viewer([]));
    expect(groups.map((g) => [g.label, labels(g.areas)])).toEqual([
      ['Today', ['Dashboard']],
      ['Members', ['Waivers']],
      ['Classes and coaching', ['Schedule', 'Workouts']],
      ['Business', ['Plans']],
    ]);
  });

  it('shows a coach their schedule and appointments without any permission', () => {
    const areas = groupsFor(viewer([], true)).flatMap((g) => g.areas);
    expect(labels(areas)).toEqual(expect.arrayContaining(['My schedule', 'Appointments']));
    expect(labels(areas)).not.toContain('Coaches');
  });

  it('shows an area to holders of any one of its permissions', () => {
    expect(labels(groupsFor(viewer(['payroll.read'])).flatMap((g) => g.areas))).toContain('Coaches');
    expect(labels(groupsFor(viewer(['inbox.read'])).flatMap((g) => g.areas))).toContain('Inbox');
    expect(labels(groupsFor(viewer(['message.read', 'inbox.reply'])).flatMap((g) => g.areas))).not.toContain('Inbox');
    expect(labels(groupsFor(viewer(['report.money'])).flatMap((g) => g.areas))).toContain('Reports');
  });
});

describe('shortcutsFor', () => {
  it('gives an owner the desk, the schedule and people', () => {
    expect(labels(shortcutsFor(groupsFor(owner)))).toEqual(['Dashboard', 'Front desk', 'Schedule', 'People']);
  });

  it('has room for the inbox before people, but not in front of a coach’s own schedule', () => {
    const permissions = ['attendance.manage', 'people.read', 'inbox.read'];
    expect(labels(shortcutsFor(groupsFor(viewer(permissions))))).toEqual(['Dashboard', 'Front desk', 'Schedule', 'Inbox']);
    expect(labels(shortcutsFor(groupsFor(viewer(permissions, true))))).toEqual(['Dashboard', 'Front desk', 'My schedule', 'Schedule']);
  });

  it('fills up with what is left when the preferred areas are not allowed', () => {
    expect(labels(shortcutsFor(groupsFor(viewer([]))))).toEqual(['Dashboard', 'Schedule', 'Waivers', 'Workouts']);
  });
});

describe('isActive', () => {
  it('matches an area and the pages under it, and the dashboard only on itself', () => {
    expect(isActive('/shop', '/shop/stock')).toBe(true);
    expect(isActive('/coaches', '/coaching')).toBe(false);
    expect(isActive('/', '/people')).toBe(false);
    expect(isActive('/', '/')).toBe(true);
  });
});

describe('findDestinations', () => {
  it('offers the areas when nothing is typed', () => {
    const found = findDestinations(destinationsFor(viewer([])), '  ');
    expect(labels(found)).toEqual(['Dashboard', 'Waivers', 'Schedule', 'Workouts', 'Plans', 'Settings']);
  });

  it('finds pages inside an area by the start of a word, whatever the case', () => {
    expect(findDestinations(destinationsFor(owner), 'STO').map((d) => [d.label, d.within])).toEqual([
      ['Stock history', 'Shop'],
      ['Stocktakes', 'Shop'],
    ]);
  });

  it('lists an area above the pages found through its name', () => {
    expect(labels(findDestinations(destinationsFor(owner), 'shop'))).toEqual(['Shop', 'Products', 'Stock history', 'Stocktakes']);
  });

  it('matches several words across a label and its area', () => {
    expect(labels(findDestinations(destinationsFor(owner), 'work set'))).toEqual(['Workout settings']);
  });

  it('leaves out pages and actions with rules of their own that the person does not meet', () => {
    const seller = destinationsFor(viewer(['retail.sell', 'message.read']));
    expect(labels(findDestinations(seller, 'shop'))).toEqual(['Shop']);
    expect(labels(findDestinations(seller, 'broadcast'))).toEqual(['Broadcasts']);
    expect(labels(findDestinations(destinationsFor(owner), 'broadcast'))).toEqual(['Broadcasts', 'Write a broadcast']);
  });

  it('never offers what belongs to an area the person cannot open', () => {
    expect(findDestinations(destinationsFor(viewer([])), 'stock')).toEqual([]);
  });
});
