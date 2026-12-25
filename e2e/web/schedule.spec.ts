import { expect, test } from '../support/test.ts';
import { clockTime, inMinutes, wallClock, ZONE } from '../support/time.ts';
import { alert, dialog, row } from '../support/web.ts';

const WEEK = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

test('without a location the schedule says to add one', async ({ owner }) => {
  await owner.goto('/schedule');
  await expect(owner.getByText('Add a location first')).toBeVisible();
});

test('a one-off session is shown at the time that was typed, in the location’s zone', async ({ owner, gym }) => {
  await gym.addLocation();
  const start = inMinutes(40);
  await owner.goto('/schedule');
  await owner.getByRole('button', { name: 'New one-off session' }).click();
  await dialog(owner).getByLabel('Session name').fill('Open Workshop');
  await dialog(owner).getByLabel('Date').fill(wallClock(start).date);
  await dialog(owner).getByLabel('Start time').fill(wallClock(start).time);
  await dialog(owner).getByLabel('Capacity').fill('8');
  await dialog(owner).getByRole('button', { name: 'Create session' }).click();
  await expect(row(owner, 'Open Workshop')).toContainText('0 / 8');
  await expect(row(owner, 'Open Workshop')).toContainText('One-off');
  await expect(row(owner, 'Open Workshop')).toContainText(clockTime(start));
  await owner.goto('/');
  await expect(row(owner, 'Open Workshop')).toContainText('0 / 8');
});

test('recurring classes keep to their location’s week and clock', async ({ owner, gym }) => {
  await gym.addLocation('Downtown', 'Europe/London');
  // Half an hour off, so never the zone of the tests, in which case the schedule would not name it.
  await gym.addLocation('Uptown', 'Asia/Kolkata');
  await owner.goto('/schedule');
  await owner.getByRole('button', { name: 'New recurring class' }).click();
  await dialog(owner).getByLabel('Class name').fill('London Lift');
  await dialog(owner).getByLabel('Location').selectOption({ label: 'Downtown' });
  for (const day of WEEK) await dialog(owner).getByLabel(day).check();
  await dialog(owner).getByLabel('Start time').fill('07:30');
  await dialog(owner).getByRole('button', { name: 'Create class' }).click();
  await expect(dialog(owner)).toBeHidden();

  await owner.getByRole('button', { name: 'New recurring class' }).click();
  await dialog(owner).getByLabel('Class name').fill('Kolkata Flow');
  await dialog(owner).getByLabel('Location').selectOption({ label: 'Uptown' });
  await expect(dialog(owner)).toContainText('Times are in Asia/Kolkata');
  await dialog(owner).getByLabel('Wednesday').check();
  await dialog(owner).getByLabel('Start time').fill('05:15');
  await dialog(owner).getByRole('button', { name: 'Create class' }).click();
  await expect(dialog(owner)).toBeHidden();

  await owner.getByRole('button', { name: /Next week/ }).click();
  await expect(row(owner, 'London Lift')).toHaveCount(7);
  await expect(row(owner, 'London Lift').first()).toContainText('7:30 AM – 8:30 AM');
  // Quarter past five on Wednesday in Kolkata is still Tuesday in UTC.
  const wednesday = owner.getByRole('region', { name: /^Wed,/ }).getByRole('row').filter({ hasText: 'Kolkata Flow' });
  await expect(wednesday).toContainText('5:15 AM – 6:15 AM');
  await expect(wednesday).toContainText('GMT+5:30');
  await owner.getByLabel('Location').selectOption({ label: 'Uptown' });
  await expect(row(owner, 'London Lift')).toHaveCount(0);
  await expect(row(owner, 'Kolkata Flow')).toHaveCount(1);
});

test('edit a recurring class, then deactivate it, which cancels its sessions once confirmed', async ({ owner, gym }) => {
  const { id: locationId } = await gym.addLocation();
  await gym.addSeries(locationId, 'Morning Strength');
  await owner.goto('/schedule');
  await owner.getByRole('tab', { name: 'Recurring classes' }).click();
  await expect(row(owner, 'Morning Strength')).toContainText('6:00 AM · 60 min');
  await row(owner, 'Morning Strength').getByRole('button', { name: 'Edit' }).click();
  await dialog(owner).getByLabel('Name').fill('Morning Strength Club');
  await dialog(owner).getByLabel('Capacity').fill('21');
  await dialog(owner).getByRole('button', { name: 'Save changes' }).click();
  await expect(row(owner, 'Morning Strength Club')).toContainText('21');

  await row(owner, 'Morning Strength Club').getByRole('button', { name: 'Edit' }).click();
  await dialog(owner).getByLabel('Active').uncheck();
  await expect(dialog(owner)).toContainText('Deactivating cancels every upcoming session');
  await dialog(owner).getByRole('button', { name: 'Save changes' }).click();
  await expect(alert(dialog(owner))).toContainText('Tick the box to confirm');
  await dialog(owner).getByLabel('Cancel those sessions').check();
  await dialog(owner).getByRole('button', { name: 'Save changes' }).click();
  await expect(row(owner, 'Morning Strength Club')).toContainText('Paused');
  await owner.getByRole('tab', { name: 'Week' }).click();
  await owner.getByRole('button', { name: /Next week/ }).click();
  await expect(row(owner, 'Morning Strength Club').first()).toContainText('Canceled');
});

test('cancel one class', async ({ owner, gym }) => {
  const { id: locationId } = await gym.addLocation();
  await gym.addClass(locationId, 'Open Workshop', inMinutes(40));
  await owner.goto('/schedule');
  await owner.getByRole('link', { name: 'Open Workshop' }).click();
  await expect(owner.getByText(`Main Floor (${ZONE})`)).toBeVisible();
  await owner.getByRole('button', { name: 'Cancel class' }).click();
  await expect(dialog(owner)).toContainText('This cannot be undone');
  await dialog(owner).getByRole('button', { name: 'Cancel class' }).click();
  await expect(owner.getByRole('heading', { level: 1 })).toContainText('Canceled');
});

test('staff book someone into a class and check them in', async ({ owner, gym }) => {
  const { id: locationId } = await gym.addLocation();
  const session = await gym.addClass(locationId, 'Open Workshop', inMinutes(20));
  const { id } = await gym.addPerson('Alex', 'Member');
  await gym.sell(id, (await gym.addMonthlyPlan()).id);
  await owner.goto(`/schedule/sessions/${session.id}`);
  await expect(owner.getByText('Nobody is booked yet')).toBeVisible();
  await owner.getByLabel('Find a person').fill('Alex');
  const found = owner.getByRole('list', { name: 'Search results' }).getByRole('listitem').filter({ hasText: 'Alex Member' });
  await found.getByRole('button', { name: 'Book', exact: true }).click();
  await expect(row(owner, 'Alex Member')).toContainText('Booked');
  await expect(owner.getByText('1 of 8')).toBeVisible();
  await row(owner, 'Alex Member').getByRole('button', { name: 'Check in', exact: true }).click();
  await expect(row(owner, 'Alex Member').getByText('Checked in', { exact: true })).toBeVisible();

  await owner.goto(`/people/${id}`);
  await owner.getByRole('tab', { name: 'Check-ins' }).click();
  await expect(row(owner, 'Main Floor')).toContainText('By staff');
});
