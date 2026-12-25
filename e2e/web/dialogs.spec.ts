import { apiPath, expect, expectNoSidewaysScroll, test } from '../support/test.ts';
import { alert, dialog } from '../support/web.ts';

// Every dialog of the web app is the same component; these are what it promises whatever is in it.

test('the focus stays in a dialog, and goes back to the button that opened it', async ({ owner }) => {
  await owner.goto('/people');
  const opener = owner.getByRole('button', { name: 'Add person' }).first();
  await opener.click();
  await expect(dialog(owner).getByLabel('First name')).toBeFocused();
  // Past the last field the browser's own bar has a turn, which leaves the focus on no element of the page.
  const outside = () => owner.evaluate(() => (document.activeElement === document.body || document.activeElement?.closest('dialog') ? undefined : document.activeElement?.outerHTML));
  for (const key of ['Shift+Tab', 'Tab']) {
    for (let i = 0; i < 30; i++) {
      await owner.keyboard.press(key);
      expect(await outside(), `after ${key}`).toBeUndefined();
    }
  }
  await owner.keyboard.press('Escape');
  await expect(owner.locator('dialog')).toHaveCount(0);
  await expect(opener).toBeFocused();
});

test('Escape closes only the topmost dialog', async ({ owner, gym }) => {
  const { id: locationId } = await gym.addLocation();
  const { userId: coachUserId } = await gym.addCoach('Ann Archer');
  const { id: typeId } = await gym.addAppointmentType();
  const { id: personId } = await gym.addPerson('Alex', 'Client');
  const startsAt = new Date(Date.now() + 3 * 86_400_000);
  startsAt.setUTCHours(15, 0, 0, 0);
  await gym.bookAppointment({ personId, typeId, coachUserId, locationId, startsAt });
  await owner.goto(`/people/${personId}?tab=appointments`);
  await owner.getByRole('button', { name: 'Open', exact: true }).click();
  await owner.getByRole('button', { name: 'Cancel booking' }).click();
  await expect(owner.locator('dialog')).toHaveCount(2);

  // Held down, it repeats, which is still one press.
  await owner.keyboard.down('Escape');
  await owner.keyboard.down('Escape');
  await owner.keyboard.up('Escape');
  await expect(owner.locator('dialog')).toHaveCount(1);
  const below = owner.getByRole('dialog', { name: 'Personal training' });
  await expect(below).toBeVisible();
  await expect(below.getByRole('button', { name: 'Cancel booking' })).toBeFocused();
  await owner.keyboard.press('Escape');
  await expect(owner.locator('dialog')).toHaveCount(0);
});

test('a dialog that is saving stays until it is known how that went', async ({ owner }) => {
  await owner.goto('/plans');
  await owner.getByRole('button', { name: 'New plan' }).first().click();
  await dialog(owner).getByLabel('Name').fill('Monthly');
  await dialog(owner).getByLabel(/^Price/).fill('49');
  let lose: () => void = () => undefined;
  const lost = new Promise<void>((resolve) => (lose = resolve));
  await owner.route(apiPath('/orgs/*/plans'), async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    await lost;
    await route.abort();
  });
  await dialog(owner).getByRole('button', { name: 'Create plan' }).click();
  await expect(dialog(owner).getByRole('button', { name: 'Saving…' })).toBeDisabled();
  await expect(dialog(owner).getByRole('button', { name: 'Close' })).toBeDisabled();
  // Several times, because a browser closes a dialog by itself when Escape is pressed again and again.
  for (let i = 0; i < 4; i++) await owner.keyboard.press('Escape');
  lose();
  await expect(alert(dialog(owner))).toContainText('Could not reach the server');
  await expect(dialog(owner).getByLabel('Name')).toHaveValue('Monthly');
  await owner.keyboard.press('Escape');
  await expect(owner.locator('dialog')).toHaveCount(0);
});

test('on a phone a dialog sits at the bottom and fits the screen', async ({ owner }) => {
  await owner.setViewportSize({ width: 390, height: 844 });
  await owner.goto('/plans');
  await owner.getByRole('button', { name: 'New plan' }).first().click();
  const box = (await dialog(owner).boundingBox())!;
  expect([box.x, box.width, box.y + box.height]).toEqual([0, 390, 844]);
  await expectNoSidewaysScroll(owner);
});
