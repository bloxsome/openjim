import type { Page } from '@playwright/test';
import { expect, expectNoSidewaysScroll, test } from '../support/test.ts';
import { expectSent } from '../support/outbox.ts';
import { newEmail } from '../support/gym.ts';
import { clockTime, inDays, inMinutes, nextTime, wallClock, ZONE } from '../support/time.ts';
import { dialog, item } from '../support/web.ts';

/** Where the calendar shows a time, in a column that starts at seven. */
const HOUR_PX = 52;
async function pointAt(page: Page, column: string, hour: number) {
  const grid = page.getByTestId(`grid-${column}`);
  await grid.scrollIntoViewIfNeeded();
  const box = (await grid.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + (hour - 7) * HOUR_PX + 4 };
}
async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 4 });
  await page.mouse.move(to.x, to.y, { steps: 4 });
  await page.mouse.up();
}
const pickTime = (scope: Page | ReturnType<typeof dialog>, time: string, day = 1) => scope.getByRole('region', { name: /, \d{4}$/ }).nth(day).getByRole('button', { name: time, exact: true }).click();

test('a prospect books an intro from the gym’s link and appears as a lead with the appointment', async ({ owner, open, gym }) => {
  const { id: locationId } = await gym.addLocation();
  await gym.addCoach('Kim Coach', locationId);
  await owner.goto('/appointments?tab=types');
  await owner.getByRole('button', { name: 'New type' }).click();
  await dialog(owner).getByLabel('Name').fill('Free intro');
  await dialog(owner).getByLabel('Length (minutes)').fill('30');
  await dialog(owner).getByLabel(/^Price per person/).fill('0');
  await dialog(owner).getByLabel('Anyone can book it').check();
  await dialog(owner).getByRole('button', { name: 'Create type' }).click();
  await expect(item(owner, 'Free intro')).toContainText('30 min · Free');
  const link = (await owner.getByTestId('booking-link').innerText()).trim();

  const prospect = await open();
  await prospect.goto(link);
  await pickTime(prospect, '10:00 AM');
  await expect(prospect.getByText('with Kim Coach')).toBeVisible();
  const email = newEmail('pat');
  await prospect.getByLabel('First name').fill('Pat');
  await prospect.getByLabel('Last name').fill('Prospect');
  await prospect.getByLabel('Email').fill(email);
  await prospect.getByRole('button', { name: 'Book', exact: true }).click();
  await expect(prospect.getByRole('heading', { name: 'You are booked' })).toBeVisible();
  await expectSent(email, '/booking/');

  await owner.goto('/people');
  await owner.getByRole('link', { name: 'Pat Prospect' }).click();
  await expect(owner.getByText('Lead', { exact: true })).toBeVisible();
  await owner.getByRole('tab', { name: 'Appointments' }).click();
  await expect(item(owner, 'Free intro')).toContainText('with Kim Coach');

  await prospect.getByRole('button', { name: 'Cancel booking' }).click();
  await dialog(prospect).getByRole('button', { name: 'Cancel booking' }).click();
  await expect(prospect.getByRole('heading', { name: 'This booking is canceled' })).toBeVisible();
  await owner.reload();
  await expect(item(owner, 'Free intro')).toContainText('Canceled');
});

test('staff draw an appointment on a coach’s week, beside the classes, and drag it to another time', async ({ owner, gym }) => {
  const { id: locationId } = await gym.addLocation();
  const kim = await gym.addCoach('Kim Coach', locationId);
  await gym.addAppointmentType();
  await gym.addPerson('Alex', 'Client');
  const day = wallClock(inDays(7)).date;
  const later = wallClock(inDays(8)).date;
  await gym.addClass(locationId, 'Noon class', new Date(Math.floor(inDays(7).getTime() / 3_600_000) * 3_600_000), 8, kim.userId);

  await owner.goto('/appointments');
  await owner.getByRole('button', { name: 'Next week' }).click();
  await expect(owner.getByTestId(`grid-${day}`).getByRole('button', { name: /Noon class/ })).toBeVisible();

  const ten = await pointAt(owner, day, 8);
  await drag(owner, ten, { x: ten.x, y: ten.y + HOUR_PX - 8 });
  await expect(dialog(owner).getByLabel('Time')).toHaveValue('08:00');
  await expect(dialog(owner).getByLabel('Date')).toHaveValue(day);
  await dialog(owner).getByLabel('Client').fill('Alex');
  await dialog(owner).getByRole('button', { name: /Alex Client/ }).click();
  await dialog(owner).getByLabel('Payment').selectOption({ label: 'Already paid at the gym' });
  await dialog(owner).getByRole('button', { name: 'Book', exact: true }).click();
  await expect(dialog(owner)).toBeHidden();

  const entry = (column: string) => owner.getByTestId(`grid-${column}`).getByRole('button', { name: /Alex Client/ });
  const block = (await entry(day).boundingBox())!;
  const target = await pointAt(owner, later, 9);
  await drag(owner, { x: block.x + block.width / 2, y: block.y + 6 }, { x: target.x, y: target.y + 6 });
  await expect(dialog(owner).getByLabel('Time')).toHaveValue('09:00');
  await dialog(owner).getByRole('button', { name: 'Move', exact: true }).click();
  await expect(dialog(owner)).toBeHidden();
  await expect(entry(later)).toContainText('9:00 AM');
  await expect(entry(day)).toHaveCount(0);

  await entry(later).click();
  await expect(dialog(owner).getByRole('listitem')).toContainText('Paid');
  await dialog(owner).getByRole('button', { name: 'Move', exact: true }).click();
  await dialog(owner).getByLabel('Date').fill(day);
  await dialog(owner).getByLabel('Time').fill('12:00');
  await dialog(owner).getByRole('button', { name: 'Move', exact: true }).click();
  await expect(dialog(owner).getByRole('alert')).toContainText('Kim Coach is busy with Noon class');
});

test('a member books with a training pack, changes the time, and gets the credit back on canceling', async ({ open, gym }) => {
  const { id: locationId } = await gym.addLocation();
  await gym.addCoach('Kim Coach', locationId);
  const type = await gym.addAppointmentType();
  const alice = await gym.addMember('Alice', 'Member');
  await gym.sell(alice.personId, (await gym.addTrainingPack(type.id)).id);
  const page = await open(alice);
  await page.goto('/member');
  await page.getByRole('link', { name: 'Book with a coach' }).click();
  await pickTime(page, '9:00 AM', 2);
  await expect(page.getByLabel('Pay with')).toContainText('One credit from 10 sessions');
  await page.getByRole('button', { name: 'Book', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Booked:' })).toContainText('Personal training with Kim Coach');

  const mine = item(page, 'Personal training').first();
  await mine.getByRole('button', { name: 'Change time' }).click();
  await pickTime(dialog(page), '3:00 PM', 2);
  await dialog(page).getByRole('button', { name: 'Change to this time' }).click();
  await expect(mine).toContainText('3:00 PM');
  await page.goto('/member');
  await expect(item(page, 'Credits: 9 left')).toBeVisible();

  await mine.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(dialog(page)).toContainText('Your credit is returned to you.');
  await dialog(page).getByRole('button', { name: 'Cancel appointment' }).click();
  await expect(page.getByText('You have no appointment coming up.')).toBeVisible();
  await expect(item(page, 'Credits: 10 left')).toBeVisible();
});

test('without a pack, a member saves a card and pays for one session', async ({ open, gym }) => {
  await gym.takePayments();
  const { id: locationId } = await gym.addLocation();
  await gym.addCoach('Kim Coach', locationId);
  await gym.addAppointmentType();
  const page = await open(await gym.addMember('Bo', 'Member'));
  await page.goto('/member/appointments');
  await expect(page.getByText('save a payment method first')).toBeVisible();
  await page.getByRole('button', { name: 'Add a payment method' }).click();
  await page.getByLabel('Test payment method').selectOption('pm_fake_ok');
  await page.getByRole('button', { name: 'Save test payment method' }).click();
  await pickTime(page, '9:00 AM', 2);
  await page.getByRole('button', { name: 'Book and pay $60.00' }).click();
  await expect(item(page, 'Personal training').first()).toContainText('Paid');
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('a coach finds the appointment in their schedule, keeps a private note, and the front desk checks the client in', async ({ owner, open, page, gym }) => {
    const { id: locationId } = await gym.addLocation();
    const kim = await gym.addCoach('Kim Coach', locationId);
    const type = await gym.addAppointmentType('Personal training', { public: true });
    const alex = await gym.addPerson('Alex', 'Client');
    const startsAt = inMinutes(10);
    await gym.bookAppointment({ personId: alex.id, typeId: type.id, coachUserId: kim.userId, locationId, startsAt });

    const coach = await open(kim);
    await coach.setViewportSize({ width: 390, height: 844 });
    for (const path of ['/appointments', '/coaching']) {
      await coach.goto(path);
      await expect(coach.getByRole('button', { name: /Alex Client/ })).toContainText(clockTime(startsAt));
      await expectNoSidewaysScroll(coach);
    }
    await coach.getByRole('button', { name: /Alex Client/ }).click();
    await dialog(coach).getByRole('link', { name: 'Alex Client' }).click();
    await coach.getByLabel('New note').fill('Old knee injury, no jumping.');
    await coach.getByRole('button', { name: 'Add note' }).click();
    await expect(item(coach, 'Old knee injury')).toBeVisible();
    await expectNoSidewaysScroll(coach);

    await owner.goto(`/people/${alex.id}?tab=appointments`);
    await expect(item(owner, 'Personal training')).toBeVisible();
    await expect(owner.getByText('My private notes')).toHaveCount(0);
    await owner.goto('/front-desk');
    await owner.getByLabel('Find a person').fill('Alex');
    await owner.getByRole('button', { name: /Alex Client/ }).click();
    await item(owner, 'Personal training').getByRole('button', { name: 'Check in', exact: true }).click();

    await expect(owner.getByText('is checked in to Personal training')).toBeVisible();
    await expect(item(owner, 'Personal training')).toContainText('Checked in');

    await owner.goto('/appointments?tab=types');
    await expect(owner.getByTestId('booking-link')).toBeVisible();
    await expectNoSidewaysScroll(owner);
    await page.goto(`/book/${gym.slug}`);
    await expect(page.getByRole('heading', { name: /^Book at/ })).toBeVisible();
    await expect(page.getByText('$60.00, paid at the gym')).toBeVisible();
  });
});

test('appointments with a coach who has left are listed until they are moved to someone else', async ({ owner, gym }) => {
  const { id: locationId } = await gym.addLocation();
  const kim = await gym.addCoach('Kim Coach', locationId);
  await gym.addCoach('Lee Coach', locationId);
  const type = await gym.addAppointmentType();
  const alex = await gym.addPerson('Alex', 'Client');
  const startsAt = new Date(Math.floor(inDays(3).getTime() / 86_400_000) * 86_400_000 + 17 * 3_600_000);
  await gym.bookAppointment({ personId: alex.id, typeId: type.id, coachUserId: kim.userId, locationId, startsAt });
  await gym.removeStaff(kim.userId);

  await owner.goto('/appointments');
  const stranded = owner.getByRole('list', { name: 'Appointments without a coach' });
  await expect(stranded.getByRole('listitem')).toContainText('Alex Client: Personal training with Kim Coach');
  await stranded.getByRole('button', { name: 'Open' }).click();
  await dialog(owner).getByRole('button', { name: 'Move', exact: true }).click();
  await dialog(owner).getByRole('button', { name: 'Move', exact: true }).click();
  await expect(stranded).toBeHidden();
});

test('staff repeat an appointment around what stands in the way, move the rest of it, and cancel what is left', async ({ owner, open, gym }) => {
  const { id: locationId } = await gym.addLocation();
  const kim = await gym.addCoach('Kim Coach', locationId);
  const type = await gym.addAppointmentType();
  const alice = await gym.addMember('Alice', 'Member');
  await gym.sell(alice.personId, (await gym.addTrainingPack(type.id)).id);
  const other = await gym.addPerson('Alex', 'Client');
  const on = (days: number) => wallClock(inDays(days)).date;
  const nine = (days: number) => new Date(nextTime('09:00', ZONE).getTime() + (days - 2) * 86_400_000);
  await gym.bookAppointment({ personId: other.id, typeId: type.id, coachUserId: kim.userId, locationId, startsAt: nine(9) });

  await owner.goto(`/people/${alice.personId}?tab=appointments`);
  await owner.getByRole('button', { name: 'Book an appointment' }).click();
  const form = dialog(owner);
  await form.getByLabel('Date', { exact: true }).fill(on(2));
  await form.getByLabel('Time', { exact: true }).fill('09:00');
  await form.getByLabel('Repeat').selectOption({ label: 'Every week' });
  await form.getByLabel('Times').fill('4');
  await form.getByRole('button', { name: 'Look at the dates' }).click();
  await expect(form.getByRole('status')).toContainText('Something stands in the way of 1 of 4 dates.');
  const dates = form.getByRole('list', { name: 'Dates' }).getByRole('listitem');
  await expect(dates.nth(1)).toContainText('Kim Coach is busy with Personal training');
  await form.getByRole('button', { name: 'Book 4 appointments' }).click();
  await expect(form.getByRole('alert')).toContainText('Skip it, change it, or choose to book it anyway.');
  await dates.nth(1).getByRole('button', { name: 'Change' }).click();
  await form.getByLabel('New time').fill('11:00');
  await form.getByRole('button', { name: 'Use this' }).click();
  await expect(form.getByRole('status')).toContainText('Nothing stands in the way.');
  await dates.nth(3).getByRole('button', { name: 'Skip' }).click();
  await expect(dates.nth(3)).toContainText('Skipped');

  // Somebody else is quicker with one of them.
  await gym.bookAppointment({ personId: other.id, typeId: type.id, coachUserId: kim.userId, locationId, startsAt: nine(16) });
  await form.getByRole('button', { name: 'Book 3 appointments' }).click();
  await expect(form.getByRole('alert')).toContainText('Nothing was changed');
  await dates.nth(2).getByRole('button', { name: 'Skip' }).click();
  await dates.nth(3).getByRole('button', { name: 'Put back' }).click();
  await form.getByRole('button', { name: 'Book 3 appointments' }).click();
  await expect(form).toBeHidden();
  await expect(item(owner, 'Repeats every week')).toHaveCount(3);
  await expectSent(alice.email, 'You are booked: Personal training');

  const page = await open(alice);
  await page.goto('/member');
  await expect(item(page, 'Repeats every week')).toHaveCount(3);
  await expect(item(page, 'Credits: 7 left')).toBeVisible();
  await page.getByRole('list', { name: 'My upcoming appointments' }).getByRole('listitem').first().getByRole('button', { name: 'Cancel', exact: true }).click();
  await dialog(page).getByRole('button', { name: 'Cancel appointment' }).click();
  await expect(item(page, 'Repeats every week')).toHaveCount(2);

  await owner.reload();
  await item(owner, '11:00 AM').getByRole('button', { name: 'Open' }).click();
  await expect(form).toContainText('Repeats every week, 2 still to come');
  await form.getByRole('button', { name: 'Move', exact: true }).click();
  await form.getByLabel('Which ones').selectOption({ label: 'This and the following' });
  await form.getByLabel('Time', { exact: true }).fill('14:00');
  await form.getByRole('button', { name: 'Look at the dates' }).click();
  await form.getByRole('button', { name: 'Move 2 appointments' }).click();
  await expect(item(owner, '2:00 PM')).toHaveCount(2);

  await form.getByRole('button', { name: 'Cancel booking' }).click();
  await dialog(owner).last().getByLabel('Which ones').selectOption({ label: 'All that are still to come' });
  await dialog(owner).last().getByRole('button', { name: 'Cancel bookings' }).click();
  await expect(dialog(owner).getByText('This appointment was canceled.')).toBeVisible();
  await page.reload();
  await expect(page.getByText('You have no appointment coming up.')).toBeVisible();
  await expect(item(page, 'Credits: 10 left')).toBeVisible();
});

test('a series on a phone shows the dates that no plan covers, and is marked on the calendar', async ({ owner, gym }) => {
  await owner.setViewportSize({ width: 390, height: 844 });
  const { id: locationId } = await gym.addLocation();
  await gym.addCoach('Kim Coach', locationId);
  await gym.addAppointmentType();
  const alex = await gym.addPerson('Alex', 'Client');
  await owner.goto(`/people/${alex.id}?tab=appointments`);
  await owner.getByRole('button', { name: 'Book an appointment' }).click();
  const form = dialog(owner);
  await form.getByLabel('Time', { exact: true }).fill('09:00');
  await form.getByLabel('Repeat').selectOption({ label: 'Every 2 weeks' });
  await form.getByLabel('Times').fill('3');
  await form.getByRole('button', { name: 'Look at the dates' }).click();
  await expect(form.getByRole('status')).toContainText('Something stands in the way of 3 of 3 dates.');
  await expectNoSidewaysScroll(owner);
  await form.getByRole('button', { name: 'Book 3 of them anyway' }).click();
  await form.getByRole('button', { name: 'Book 3 appointments' }).click();
  await expect(form).toBeHidden();
  await expect(item(owner, 'No membership or pack covers it yet')).toHaveCount(3);
  await expectNoSidewaysScroll(owner);
  await owner.goto('/appointments');
  await owner.getByRole('button', { name: 'Next day' }).click();
  await expect(owner.getByRole('button', { name: /↻ Alex Client.*repeats, not covered/ })).toBeVisible();
});
