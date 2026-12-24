import { apiPath, expect, test } from '../support/test.ts';
import { alert } from '../support/web.ts';

const broken = (body: object) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });

test.beforeEach(({ problems }) => problems.allow(/TypeError/));

test('a staff page that breaks keeps the navigation, and can be tried again', async ({ owner, gym }) => {
  await gym.addMonthlyPlan('Unlimited');
  await owner.route(apiPath('/orgs/*/plans'), (route) => route.fulfill(broken([null])));
  await owner.goto('/plans');
  await expect(alert(owner).getByRole('heading', { name: 'Something went wrong' })).toBeVisible();
  await expect(owner.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'People' })).toBeVisible();
  await owner.unroute(apiPath('/orgs/*/plans'));
  await owner.getByRole('button', { name: 'Try again' }).click();
  await expect(owner.getByText('Unlimited', { exact: true })).toBeVisible();
});

test('a page outside the staff area that breaks, or does not exist, leads to the start page', async ({ open, gym }) => {
  const page = await open(await gym.addMember('Mia', 'Berg'));
  await page.route(apiPath('/me'), (route) => route.fulfill(broken({ user: {}, memberships: [], memberOf: {} })));
  await page.goto('/member');
  await expect(alert(page).getByRole('heading', { name: 'Something went wrong' })).toBeVisible();
  await page.unroute(apiPath('/me'));
  await page.getByRole('link', { name: 'Go to the start page' }).click();
  await expect(page).toHaveURL(/\/member$/);
  await expect(page.getByRole('heading', { name: gym.name })).toBeVisible();

  expect((await page.goto('/no-such-page'))?.status()).toBe(404);
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
  await page.getByRole('link', { name: 'Go to the start page' }).click();
  await expect(page).toHaveURL(/\/member$/);
});
