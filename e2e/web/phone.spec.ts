import { expect, expectNoSidewaysScroll, test } from '../support/test.ts';
import { inMinutes } from '../support/time.ts';
import { dialog, nav, PHONE, row } from '../support/web.ts';

test.use({ viewport: PHONE });

test('every page fits a phone', async ({ owner, open, page, gym }) => {
  test.slow();
  await gym.takePayments();
  await gym.allowMarketing();
  const waiver = await gym.addWaiver();
  const plan = await gym.addMonthlyPlan();
  const { id: locationId } = await gym.addLocation();
  await gym.addSeries(locationId, 'Morning Strength');
  const session = await gym.addClass(locationId, 'Open Workshop', inMinutes(40));
  const member = await gym.addMember('Maximiliana', 'Featherstonehaugh-Cholmondeley');
  const { invoice } = await gym.sell(member.personId, plan.id);
  await gym.book(session.id, member.personId);
  await gym.write(member.personId, 'Hello');
  await gym.addProduct(locationId, 'Competition T-shirt', [{ size: 'Extra large', color: 'midnight blue', priceAmount: 4500 }]);
  await gym.addReader(locationId, 'fake-reader-ok');
  const coach = await gym.addCoach('Bartholomew Featherstonehaugh', locationId);
  const type = await gym.addAppointmentType('Personal training', { public: true });
  await gym.bookAppointment({ personId: member.personId, typeId: type.id, coachUserId: coach.userId, locationId, startsAt: inMinutes(120) });

  for (const [path, words] of [
    ['/', 'Today’s classes'],
    ['/people', 'Maximiliana'],
    [`/people/${member.personId}`, 'Last visit'],
    [`/people/${member.personId}?tab=memberships`, 'Monthly Unlimited'],
    [`/people/${member.personId}?tab=messages`, 'Message history'],
    [`/people/${member.personId}?tab=appointments`, 'Personal training'],
    ['/appointments', 'Bartholomew'],
    ['/appointments?tab=types', 'Personal training'],
    ['/schedule', 'Open Workshop'],
    [`/schedule/sessions/${session.id}`, 'Maximiliana'],
    ['/plans', 'Monthly Unlimited'],
    ['/billing', 'Monthly Unlimited'],
    [`/billing/${invoice.id}`, 'Outside OpenJim'],
    ['/till', 'Competition T-shirt'],
    ['/shop', 'Nothing was sold here on this day'],
    ['/shop/products', 'Competition T-shirt'],
    ['/shop/stock', 'Received'],
    ['/shop/stocktakes', 'Nothing has been counted yet'],
    ['/waivers', 'Liability Waiver'],
    [`/waivers/${waiver.id}`, 'Nobody has signed yet'],
    ['/messages', 'Hello'],
    ['/messages/templates', 'Built-in messages'],
    ['/messages/templates/booking.promoted', 'Send me a test'],
    ['/messages/broadcasts/new', 'who match'],
    ['/messages/automations/new', 'Starts when'],
    ['/settings', 'Quiet hours for texts'],
  ] as const) {
    await test.step(path, async () => {
      await owner.goto(path);
      await expect(owner.getByRole('main').getByText(words).first()).toBeVisible();
      await expect(owner.getByRole('status').filter({ hasText: 'Loading' })).toHaveCount(0);
      await expectNoSidewaysScroll(owner);
    });
  }
  const mine = await open(member);
  await mine.goto('/member');
  await expect(mine.getByRole('list', { name: 'My upcoming classes' })).toContainText('Open Workshop');
  await expectNoSidewaysScroll(mine);
  for (const [path, words] of [
    ['/member/membership', 'Monthly Unlimited'],
    ['/member/profile', 'Featherstonehaugh-Cholmondeley'],
    ['/member/workouts', 'My workout settings'],
    ['/member/records', 'No lifts yet'],
  ] as const) {
    await mine.goto(path);
    await expect(mine.getByRole('main').getByText(words).first()).toBeVisible();
    await expect(mine.getByRole('status').filter({ hasText: 'Loading' })).toHaveCount(0);
    await expectNoSidewaysScroll(mine);
  }
  await mine.goto('/member/appointments');
  await expect(mine.getByRole('button', { name: '10:00 AM' }).first()).toBeVisible();
  await expectNoSidewaysScroll(mine);
  await page.goto(`/book/${gym.slug}`);
  await expect(page.getByRole('button', { name: '10:00 AM' }).first()).toBeVisible();
  await expectNoSidewaysScroll(page);
  for (const path of ['/login', '/register', '/forgot-password', `/join/${gym.slug}`]) {
    await page.goto(path);
    await expect(page.getByRole('textbox').first()).toBeVisible();
    await expectNoSidewaysScroll(page);
  }
});

test('the bar leads to every area, and the roster’s actions are within reach', async ({ owner, gym }) => {
  const { id: locationId } = await gym.addLocation();
  const session = await gym.addClass(locationId, 'Open Workshop', inMinutes(40));
  const { id } = await gym.addPerson('Alex', 'Member');
  await gym.book(session.id, id);
  await owner.goto(`/schedule/sessions/${session.id}`);
  await expect(row(owner, 'Alex Member').getByRole('button', { name: 'Cancel reservation' })).toBeInViewport({ ratio: 1 });
  await owner.getByRole('button', { name: 'More' }).click();
  await dialog(owner).getByRole('link', { name: 'Billing', exact: true }).click();
  await expect(owner).toHaveURL('/billing');
  await expect(dialog(owner)).toHaveCount(0);
  await expect(owner.getByRole('button', { name: 'More' })).toBeInViewport({ ratio: 1 });
  await nav(owner, 'Schedule').click();
  await expect(owner).toHaveURL('/schedule');
  await expect(nav(owner, 'Schedule')).toHaveAttribute('aria-current', 'page');
});
