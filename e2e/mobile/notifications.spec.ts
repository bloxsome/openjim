import { randomUUID } from 'node:crypto';
import type { PushLink } from '../../packages/contracts/src/push.ts';
import { Handset, notified } from '../support/handset.ts';
import { Gym, ok, PASSWORD, unique, type Actor } from '../support/gym.ts';
import { expectSent } from '../support/outbox.ts';
import { Phone } from '../support/phone.ts';
import { askForCover } from '../support/staff.ts';
import { apiPath, expect, expectNoSidewaysScroll, loseNextAnswer, test } from '../support/test.ts';
import { inDays } from '../support/time.ts';

const registered = async (who: Actor) => (await ok(who.api.GET('/v1/me/device'))).registered;

/** Yes without the screens, for tests about something else. */
async function register(who: Actor, handset: Handset) {
  await ok(who.api.PUT('/v1/me/device', { body: { service: 'fake-push', token: handset.token, platform: 'web' } }));
}

const cancelClass = (gym: Gym, sessionId: string) =>
  ok(gym.owner.api.POST('/v1/orgs/{orgId}/class-sessions/{sessionId}/cancel', { params: { path: { orgId: gym.id, sessionId } } }));

test('a member is asked after booking, hears of a canceled class and opens it, and takes none of it to the next person', async ({ open, gym }) => {
  const location = await gym.addLocation();
  const session = await gym.addClass(location.id, 'Morning Class', inDays(3));
  const mia = await gym.addMember('Mia', 'Member');
  const page = await open(mia);
  const handset = await Handset.in(page, unique('mia'));
  const phone = new Phone(page);
  await page.goto('/profile');
  await expect(phone.switch('Notifications on this phone')).not.toBeChecked();
  await page.goto(`/class/${session.id}`);
  await expect(phone.text('Morning Class')).toBeVisible();
  await expect(phone.button('Turn on notifications')).toHaveCount(0);

  await gym.book(session.id, mia.personId);
  await page.reload();
  await expect(phone.button('Turn on notifications')).toBeVisible();
  await expectNoSidewaysScroll(page);
  expect(await handset.asked()).toBe(0);
  await phone.button('Turn on notifications').click();
  await expect(phone.button('Turn on notifications')).toHaveCount(0);
  expect(await handset.asked()).toBe(1);
  await expect.poll(() => registered(mia)).toBe(true);

  await phone.page.goto('/profile');
  await expect(phone.switch('Notifications on this phone')).toBeChecked();
  await phone.switch('Reminders').click();
  await expect(phone.switch('Reminders')).not.toBeChecked();
  await page.reload();
  await expect(phone.switch('Reminders')).not.toBeChecked();
  await expect(phone.switch('Changes to bookings')).toBeChecked();
  await expectNoSidewaysScroll(page);

  await cancelClass(gym, session.id);
  await expect.poll(() => notified(handset), { timeout: 15_000 }).toHaveLength(1);
  await expectSent(mia.email, 'Morning Class');
  const [sent] = await notified(handset);
  expect(sent!.title + sent!.body).toContain('Morning Class');
  expect(await handset.shows(sent!.link)).toBe(true);
  await handset.open(sent!.link);
  await expect(page).toHaveURL('/schedule?view=bookings');
  await expect(phone.text('No upcoming bookings')).toBeVisible();

  const silenced = await handset.silenced();
  await phone.tab('Profile').click();
  await phone.button('Sign out').click();
  await expect(phone.button('Sign in')).toBeVisible();
  expect(await handset.silenced()).toBe(silenced + 1);
  expect(await handset.shows(sent!.link)).toBe(false);

  // The next person on this phone, which already allows notifications, is asked for themselves.
  const tom = await gym.addMember('Tom', 'Tester');
  await phone.field('Email').fill(tom.email);
  await phone.field('Password').fill(PASSWORD);
  await phone.button('Sign in').click();
  await phone.tab('Profile').click();
  await expect(phone.switch('Notifications on this phone')).not.toBeChecked();
  await handset.open(sent!.link);
  await expect(phone.text('This notification was for another account.')).toBeVisible();
  await phone.button('Go to the app').click();
  await expect(phone.tab('Schedule')).toBeVisible();
});

test('a refusal is final until they allow notifications in the phone’s settings', async ({ open, gym }) => {
  const location = await gym.addLocation();
  const session = await gym.addClass(location.id, 'Morning Class', inDays(3));
  const mia = await gym.addMember('Mia', 'Member');
  await gym.book(session.id, mia.personId);
  const page = await open(mia);
  const handset = await Handset.in(page, unique('mia'), 'blocked');
  const phone = new Phone(page);
  await page.goto('/bookings');
  await phone.button('Turn on notifications').click();
  await expect(phone.button('Turn on notifications')).toHaveCount(0);
  await page.reload();
  await expect(phone.button(/^Morning Class/)).toBeVisible();
  await expect(phone.button('Turn on notifications')).toHaveCount(0);

  await phone.tab('Profile').click();
  await expect(phone.text('Your phone does not let this app show notifications.')).toBeVisible();
  await expect(phone.switch('Notifications on this phone')).toHaveCount(0);
  expect(await registered(mia)).toBe(false);
  await phone.button('Open phone settings').click();
  await handset.resume();
  await expect(phone.switch('Notifications on this phone')).toBeChecked();
  expect(await registered(mia)).toBe(true);
  expect(await handset.asked()).toBe(0);

  await phone.switch('Notifications on this phone').click();
  await expect(phone.switch('Notifications on this phone')).not.toBeChecked();
  await expect.poll(() => registered(mia)).toBe(false);
  await page.reload();
  await expect(phone.switch('Notifications on this phone')).toBeVisible();
  expect(await registered(mia)).toBe(false);
});

test('“Not now” is not asked again', async ({ open, gym }) => {
  const location = await gym.addLocation();
  const session = await gym.addClass(location.id, 'Morning Class', inDays(3));
  const mia = await gym.addMember('Mia', 'Member');
  await gym.book(session.id, mia.personId);
  const page = await open(mia);
  const handset = await Handset.in(page, unique('mia'));
  const phone = new Phone(page);
  await page.goto('/bookings');
  await phone.button('Not now').click();
  await expect(phone.button('Not now')).toHaveCount(0);
  await page.reload();
  await expect(phone.button(/^Morning Class/)).toBeVisible();
  await expect(phone.button('Not now')).toHaveCount(0);
  expect(await handset.asked()).toBe(0);
});

test('a notification about a child opens at the right gym, for the child, in member mode', async ({ open, gym }) => {
  const location = await gym.addLocation();
  const session = await gym.addClass(location.id, 'Kids Class', inDays(3));
  const pat = await gym.addMember('Pat', 'Lee');
  const { childId } = await gym.addFamily(pat.personId);
  const elsewhere = await Gym.create('Elsewhere');
  await elsewhere.addLocation();
  await elsewhere.addStaff('Front desk', 'Pat Lee', pat.email);
  const page = await open(pat);
  const handset = await Handset.in(page, unique('pat'));
  await register(pat, handset);
  const phone = new Phone(page);
  await page.goto('/');
  await phone.button('As staff').click();
  await expect(phone.tab('Today')).toBeVisible();

  const link: PushLink = { for: pat.userId, org: gym.id, as: 'member', to: 'class', id: session.id, person: childId };
  await handset.open(link);
  await expect(phone.text('Kids Class')).toBeVisible();
  await expect(phone.text('For Kim')).toBeVisible();
  await expect(page).toHaveURL(`/class/${session.id}`);
  // Back leads to the tab, not out of the app.
  await page.getByRole('link', { name: 'Go back' }).filter({ visible: true }).click();
  await expect(page).toHaveURL('/schedule?view=bookings');
  await expect(phone.button('For Kim. Switch person')).toBeVisible();

  // The next one is about themselves, while the app shows the child.
  await handset.open({ for: pat.userId, org: gym.id, as: 'member', to: 'bookings' } satisfies PushLink);
  await expect(phone.button('For me. Switch person')).toBeVisible();
  await expect(phone.text('No upcoming bookings')).toBeVisible();
  await handset.open({ ...link, person: pat.personId } satisfies PushLink);
  await expect(phone.text('You no longer look after this person')).toBeVisible();
});

test('a coach is asked to cover on their phone and answers there, after signing in', async ({ open, gym }) => {
  const location = await gym.addLocation();
  const [casey, robin] = [await gym.addCoach('Casey Coach'), await gym.addCoach('Robin Coach')];
  const session = await gym.addClass(location.id, 'Evening Class', inDays(3), 8, casey.userId);
  const page = await open(robin);
  const handset = await Handset.in(page, unique('robin'));
  const phone = new Phone(page);
  await page.goto('/staff/classes');
  await expect(phone.text('Hear about your classes')).toBeVisible();
  await phone.button('Turn on notifications').click();
  await expect.poll(() => registered(robin)).toBe(true);
  await phone.tab('Account').click();
  await expect(phone.switch('Cover')).toBeChecked();
  await expectNoSidewaysScroll(page);

  await askForCover(gym, casey, session.id, 'I have a cold');
  await expect.poll(() => notified(handset), { timeout: 15_000 }).toHaveLength(1);
  const [asked] = await notified(handset);
  expect(asked!.title + asked!.body).not.toContain('cold');

  await phone.button('Sign out').click();
  await expect(phone.button('Sign in')).toBeVisible();
  await handset.open(asked!.link);
  await phone.field('Email').fill(robin.email);
  await phone.field('Password').fill(PASSWORD);
  await phone.button('Sign in').click();
  await expect(page).toHaveURL('/staff/classes');
  await expect(phone.text('Can you cover?')).toBeVisible();
  await handset.open({ for: robin.userId, org: gym.id, as: 'staff', to: 'class', id: session.id } satisfies PushLink);
  await expect(page).toHaveURL(`/staff/class/${session.id}`);
  await expect(phone.text('Evening Class')).toBeVisible();
  await page.getByRole('link', { name: 'Go back' }).filter({ visible: true }).click();
  // Signing in again on the phone where they said yes is enough.
  await phone.tab('Account').click();
  await expect(phone.switch('Notifications on this phone')).toBeChecked();
});

test('staff open a new message from its notification and answer it, and the member hears of the answer', async ({ open, gym }) => {
  await gym.addLocation();
  await gym.setMessaging({ memberMessages: true, quietStart: '00:00', quietEnd: '00:00' });
  const mia = await gym.addMember('Mia', 'Member');
  const dana = await gym.addStaff('Front desk', 'Dana Desk');
  const page = await open(dana);
  const handset = await Handset.in(page, unique('dana'));
  const phone = new Phone(page);
  await page.goto('/staff/account');
  await phone.switch('Notifications on this phone').click();
  await expect(phone.switch('Inbox')).toBeChecked();
  await expect.poll(() => registered(dana)).toBe(true);

  const miasPage = await open(mia);
  const miasHandset = await Handset.in(miasPage, unique('mia'));
  await register(mia, miasHandset);
  await ok(mia.api.POST('/v1/my/orgs/{orgId}/conversation/messages', { params: { path: { orgId: gym.id } }, body: { requestId: randomUUID(), body: 'Did I leave my shoes?' } }));
  await expect.poll(() => notified(handset), { timeout: 15_000 }).toHaveLength(1);
  const [asked] = await notified(handset);
  expect(asked!.title + asked!.body).not.toMatch(/shoes|Mia/);
  await handset.open(asked!.link);
  await expect(phone.text('Did I leave my shoes?')).toBeVisible();
  await expect(phone.text('Mia Member', { exact: true })).toBeVisible();
  await expectNoSidewaysScroll(page);

  await phone.field('Answer').fill('Yes, at the desk');
  await loseNextAnswer(page, '/orgs/*/conversations/*/replies');
  await phone.button('Send').click();
  await expect(phone.text(/Could not reach the server/)).toBeVisible();
  await phone.button('Send').click();
  await expect(phone.field('Answer')).toHaveValue('');
  await expect(page.getByText('Yes, at the desk', { exact: true }).filter({ visible: true })).toHaveCount(1);

  await expect.poll(() => notified(miasHandset), { timeout: 15_000 }).toHaveLength(1);
  await miasPage.goto('/');
  await miasHandset.open((await notified(miasHandset))[0]!.link);
  await expect(new Phone(miasPage).text('Yes, at the desk')).toBeVisible();
  await expect(miasPage).toHaveURL('/messages');
});

test('a waiver stands before what a notification opens, and only delays it', async ({ open, gym }) => {
  const location = await gym.addLocation();
  const session = await gym.addClass(location.id, 'Morning Class', inDays(3));
  const mia = await gym.addMember('Mia', 'Member');
  await gym.addWaiver();
  const page = await open(mia);
  const handset = await Handset.in(page, unique('mia'));
  const phone = new Phone(page);
  await page.goto('/');
  await handset.open({ for: mia.userId, org: gym.id, as: 'member', to: 'class', id: session.id } satisfies PushLink);
  await phone.field('Type your full name to sign').fill('Mia Member');
  await phone.button('Sign Liability Waiver').click();
  await expect(phone.text('Morning Class')).toBeVisible();
  await expect(page).toHaveURL(`/class/${session.id}`);
});

test('an address that only looks like a notification leads nowhere', async ({ open, gym }) => {
  await gym.addLocation();
  const other = await Gym.create('Other');
  const mia = await gym.addMember('Mia', 'Member');
  const page = await open(mia);
  const phone = new Phone(page);
  await page.goto(`/open?for=${mia.userId}&org=${gym.id}&as=member&to=class&id=..%2F..%2Fstaff`);
  await expect(page).toHaveURL('/schedule');
  await page.goto(`/open?for=${mia.userId}&org=${other.id}&as=member&to=bookings`);
  await expect(phone.text('You are no longer a member of this gym.')).toBeVisible();
  await page.goto(`/open?for=${mia.userId}&org=${gym.id}&as=staff&to=today`);
  await expect(phone.text('You no longer work at this gym.')).toBeVisible();
});

test('signing out without a connection still ends the notifications, once there is one', async ({ open, gym }) => {
  await gym.addLocation();
  const mia = await gym.addMember('Mia', 'Member');
  const page = await open(mia);
  const handset = await Handset.in(page, unique('mia'));
  await register(mia, handset);
  const phone = new Phone(page);
  await page.goto('/profile');
  await expect(phone.button('Sign out')).toBeVisible();
  await page.route(apiPath('/auth/logout'), (route) => route.abort());
  await phone.button('Sign out').click();
  await expect(phone.button('Sign in')).toBeVisible();
  expect(await handset.silenced()).toBeGreaterThan(0);
  expect((await mia.api.GET('/v1/me')).response.status).toBe(200);

  await page.unroute(apiPath('/auth/logout'));
  await handset.resume();
  await expect.poll(async () => (await mia.api.GET('/v1/me')).response.status).toBe(401);
});

test('a session that ends elsewhere takes its notifications along, and one tapped before leads on after signing in', async ({ open, gym }) => {
  await gym.addLocation();
  const mia = await gym.addMember('Mia', 'Member');
  const page = await open(mia);
  const handset = await Handset.in(page, unique('mia'));
  const phone = new Phone(page);
  await page.goto('/profile');
  await phone.switch('Notifications on this phone').click();
  await expect.poll(() => registered(mia)).toBe(true);
  await ok(mia.api.POST('/v1/auth/logout'));

  const link: PushLink = { for: mia.userId, org: gym.id, as: 'member', to: 'membership' };
  await handset.open(link);
  await expect(phone.button('Sign in')).toBeVisible();
  await expect.poll(handset.silenced).toBe(1);
  expect(await handset.shows(link)).toBe(false);
  await phone.signIn(mia.email);
  await expect(page).toHaveURL('/membership');
  expect(await handset.shows(link)).toBe(true);
});
