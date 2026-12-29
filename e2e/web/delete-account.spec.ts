import type { Page } from '@playwright/test';
import { ok, PASSWORD } from '../support/gym.ts';
import { expectSent } from '../support/outbox.ts';
import { expect, test } from '../support/test.ts';
import { inDays } from '../support/time.ts';
import { alert, card, item } from '../support/web.ts';

const remove = (page: Page) => page.getByRole('button', { name: 'Delete my account' });
const kept = (page: Page) => page.evaluate(() => [...Object.keys(localStorage), ...Object.keys(sessionStorage)].filter((key) => key.startsWith('openjim.')));

test('a member sees what happens, deletes their account and is signed out', async ({ open, gym }) => {
  await gym.takePayments();
  const { id: locationId } = await gym.addLocation();
  const mia = await gym.addMember('Mia', 'Member');
  await gym.addCard(mia.personId);
  await gym.sell(mia.personId, (await gym.addMonthlyPlan()).id);
  await gym.reserve(mia, (await gym.addClass(locationId, 'Yoga', inDays(2))).id);

  const page = await open(mia);
  await page.goto('/member/profile');
  await page.getByRole('link', { name: 'Delete my account' }).click();
  await expect(page).toHaveURL('/delete-account');
  const here = card(page, gym.name);
  await expect(here).toContainText('Your membership ends: Monthly Unlimited');
  await expect(here).toContainText('1 class you booked or wait for: canceled');
  await expect(here).toContainText('1 saved payment method: removed');
  await expect(here).toContainText('1 invoice with the payments, without your name');
  for (const fact of ['is not given back', 'with your name', 'cannot be undone']) await expect(item(page, fact).last()).toBeVisible();

  await page.getByLabel('Password').fill('not my password');
  await remove(page).click();
  await expect(alert(page)).toHaveText('This is not your password');
  await page.evaluate(() => localStorage.setItem('openjim.memberOrg', 'something'));
  await page.getByLabel('Password').fill(PASSWORD);
  await remove(page).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Your account is deleted' })).toBeVisible();
  await expect(page.getByRole('status')).toHaveText(`You are signed out everywhere. One last email to ${mia.email} confirms it.`);
  expect(await kept(page)).toEqual([]);
  await expectSent(mia.email, 'Your account has been deleted');

  await page.goto('/member');
  await expect(page).toHaveURL(/\/login/);
  await page.getByLabel('Email').fill(mia.email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(alert(page)).toBeVisible();
});

test('the only owner is told to make someone else an owner, and can go once they have', async ({ owner, gym }) => {
  await owner.goto('/');
  await owner.getByRole('link', { name: 'Delete my account' }).click();
  await expect(card(owner, gym.name)).toContainText('You are the only owner of this gym');
  await expect(owner.getByLabel('Password')).toHaveCount(0);
  await expect(remove(owner)).toHaveCount(0);

  const sam = await gym.addStaff('Front desk', 'Sam Staff');
  const roleId = (await gym.roles()).find((r) => r.isOwner)!.id;
  const setRole = (id: string) => ok(gym.owner.api.PATCH('/v1/orgs/{orgId}/members/{userId}', { params: { path: { orgId: gym.id, userId: sam.userId } }, body: { roleId: id } }));
  await setRole(roleId);
  await owner.getByRole('button', { name: 'Check again' }).click();
  await expect(remove(owner)).toBeVisible();

  // Something that gets in the way while the page is open is shown when they go on.
  await setRole((await gym.roles()).find((r) => r.name === 'Front desk')!.id);
  await owner.getByLabel('Password').fill(PASSWORD);
  await remove(owner).click();
  await expect(card(owner, gym.name)).toContainText('You are the only owner of this gym');
  await expect(remove(owner)).toHaveCount(0);

  await setRole(roleId);
  await owner.getByRole('button', { name: 'Check again' }).click();
  await owner.getByLabel('Password').fill(PASSWORD);
  await remove(owner).click();
  await expect(owner.getByRole('heading', { name: 'Your account is deleted' })).toBeVisible();
});

test('the page asks people to sign in first', async ({ page }) => {
  await page.goto('/delete-account');
  await expect(page).toHaveURL('/login');
});
