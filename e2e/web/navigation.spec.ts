import { ok } from '../support/gym.ts';
import { apiPath, expect, test } from '../support/test.ts';
import { dialog, nav } from '../support/web.ts';

const group = (page: Parameters<typeof nav>[0], name: string) => page.getByRole('navigation', { name: 'Main' }).getByRole('list', { name });

test('the keyboard skips the navigation and opens pages and people through search', async ({ owner, gym }) => {
  const { id } = await gym.addPerson('Alex', 'Member');
  await owner.goto('/');
  await expect(nav(owner, 'Dashboard')).toHaveAttribute('aria-current', 'page');
  await owner.keyboard.press('Tab');
  await expect(owner.getByRole('link', { name: 'Skip to content' })).toBeFocused();
  await owner.keyboard.press('Enter');
  await expect(owner.getByRole('main')).toBeFocused();

  await owner.keyboard.press('Control+k');
  const search = dialog(owner).getByRole('combobox');
  await expect(search).toBeFocused();
  await owner.keyboard.type('sto');
  await expect(dialog(owner).getByRole('option')).toHaveText([/Stock history/, /Stocktakes/]);
  await owner.keyboard.press('ArrowDown');
  await expect(dialog(owner).getByRole('option', { name: 'Stocktakes' })).toHaveAttribute('aria-selected', 'true');
  await owner.keyboard.press('Enter');
  await expect(owner).toHaveURL('/shop/stocktakes');
  await expect(dialog(owner)).toHaveCount(0);

  await owner.getByRole('button', { name: 'Search or jump to' }).click();
  await owner.keyboard.type('alex');
  await expect(dialog(owner).getByRole('option', { name: 'Alex Member' })).toHaveAttribute('aria-selected', 'true');
  await owner.keyboard.press('Enter');
  await expect(owner).toHaveURL(`/people/${id}`);

  await owner.getByRole('button', { name: 'Search or jump to' }).focus();
  await owner.keyboard.press('Enter');
  await expect(search).toBeFocused();
  await owner.keyboard.press('Escape');
  await expect(dialog(owner)).toHaveCount(0);
  await expect(owner.getByRole('button', { name: 'Search or jump to' })).toBeFocused();
});

test('the areas are grouped, and search offers nobody more than their navigation does', async ({ owner, open, gym }) => {
  await gym.addPerson('Alex', 'Member');
  await owner.goto('/');
  await expect(group(owner, 'Today').getByRole('link')).toHaveText(['Dashboard', 'Front desk', 'Till', 'Inbox']);
  await expect(group(owner, 'Business').getByRole('link')).toHaveText(['Plans', 'Billing', 'Shop', 'Reports']);

  const coach = await open(await gym.addStaff('Coach'));
  await coach.goto('/');
  await expect(nav(coach, 'Schedule')).toBeVisible();
  await expect(nav(coach, 'Billing')).toHaveCount(0);
  await expect(nav(coach, 'Inbox')).toHaveCount(0);
  await coach.keyboard.press('Control+k');
  await coach.keyboard.type('billing');
  await expect(dialog(coach)).toContainText('Nothing matches “billing”');
  await expect(dialog(coach).getByRole('option')).toHaveCount(0);
});

test('a page opens with the locations an earlier one read, and follows when they have changed', async ({ owner, gym }) => {
  await gym.addLocation('Downtown');
  const { id: locationId } = await gym.addLocation('Harbor');
  await owner.goto('/schedule');
  await expect(owner.getByLabel('Location').getByRole('option')).toHaveText(['All locations', 'Downtown', 'Harbor']);

  await ok(gym.owner.api.PATCH('/v1/orgs/{orgId}/locations/{locationId}', { params: { path: { orgId: gym.id, locationId } }, body: { name: 'Harbor East' } }));
  let answer = () => {};
  const answered = new Promise<void>((resolve) => (answer = resolve));
  await owner.route(apiPath('/orgs/*/locations'), async (route) => {
    await answered;
    await route.continue();
  });
  await nav(owner, 'Front desk').click();
  await expect(owner.getByLabel('Location').getByRole('option')).toHaveText(['Downtown', 'Harbor']);
  answer();
  await expect(owner.getByLabel('Location').getByRole('option')).toHaveText(['Downtown', 'Harbor East']);
});
