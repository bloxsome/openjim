import { ok } from '../support/gym.ts';
import { Register } from '../support/register.ts';
import { chooseOption, expect, expectNoSidewaysScroll, test } from '../support/test.ts';
import { alert, dialog, item, row } from '../support/web.ts';

const PHONE = { width: 390, height: 844 };
const link = (name: string) => ({ name, exact: true });

test('a gym that charges elsewhere keeps its products in Square: set it up, sell there and here, and see both', async ({ owner, gym }) => {
  await gym.takePayments();
  const { id: locationId } = await gym.addLocation();
  await gym.addProduct(locationId, 'Water', [{ priceAmount: 250 }], 3);
  const register = await Register.open(gym);
  const water = await register.addItem('Water', 300, 12);
  await register.addItem('Shaker', 1500, 4);

  await owner.goto('/shop/products');
  await expect(owner.getByRole('link', link('Stocktakes'))).toBeVisible();
  await expect(owner.getByRole('link', link('Square'))).toHaveCount(0);
  await owner.goto('/settings');
  await expect(owner.getByLabel('Charge cards through')).toHaveValue('fake');
  await expect(owner.getByRole('link', { name: 'Keep products and stock alike' })).toHaveCount(0);
  await owner.getByLabel('Charge cards through').selectOption('square');
  await owner.getByRole('link', { name: 'Keep products and stock alike' }).click();

  await expect(owner.getByText('subscribe it to catalog.version.updated and inventory.count.updated')).toBeVisible();
  await owner.getByLabel('Application ID').fill(register.keys.applicationId);
  await owner.getByLabel('Access token').fill('EAAA-wrong');
  await owner.getByLabel('Location ID').fill(register.keys.locationId);
  await owner.getByLabel('Webhook signature key').fill(register.keys.webhookSignatureKey);
  await owner.getByRole('button', { name: 'Save keys' }).click();
  await expect(alert(owner)).toContainText('Square');
  await owner.getByLabel('Access token').fill(register.keys.accessToken);
  await owner.getByRole('button', { name: 'Save keys' }).click();

  await owner.getByRole('radio', { name: /^In Square/ }).check();
  await expect(owner.getByLabel('Main Floor in Square')).toHaveValue('LMAIN');
  await owner.getByRole('button', { name: 'See what would change' }).click();
  const preview = owner.getByRole('region', { name: 'What would change' });
  await expect(preview).toContainText('1 product found on both sides.');
  await expect(preview).toContainText('1 product added here');
  await expect(preview).toContainText('Water: price $2.50 → $3.00');
  await owner.getByRole('button', { name: 'Connect' }).click();
  await expect(owner.getByText('2 products', { exact: true })).toBeVisible();
  await expect(item(owner, 'Added Shaker from Square.')).toBeVisible();

  await owner.getByRole('link', link('Products')).click();
  await expect(row(owner, 'Water')).toContainText('Kept in Square');
  await expect(row(owner, 'Water')).toContainText('$3.00');
  await expect(row(owner, 'Water')).toContainText('12');
  await register.sell(water.variationId, 2);
  await expect(async () => {
    await owner.reload();
    await expect(row(owner, 'Water')).toContainText('10', { timeout: 1000 });
  }).toPass();

  await row(owner, 'Water').getByRole('button', { name: 'Edit' }).click();
  await expect(dialog(owner)).toContainText('This product is kept in Square.');
  await expect(dialog(owner).getByLabel('Name', { exact: true })).not.toBeEditable();
  await dialog(owner).getByLabel('Low at').fill('4');
  await dialog(owner).getByRole('button', { name: 'Save changes' }).click();
  await expect(dialog(owner)).toBeHidden();
  await row(owner, 'Water').getByRole('button', { name: 'Change stock' }).click();
  await expect(dialog(owner)).toContainText('The stock of Water is kept in Square. Receive, count and correct it there, and it changes here too.');
  await dialog(owner).getByRole('button', { name: 'Close' }).click();

  await owner.goto('/till');
  await owner.getByRole('region', { name: 'Products', exact: true }).getByRole('button', { name: 'Water' }).click();
  const cart = owner.getByRole('region', { name: 'Cart' });
  await cart.getByRole('button', { name: 'Cash' }).click();
  await expect(cart.getByRole('heading', { name: 'Sold for $3.00' })).toBeVisible();
  await expect.poll(() => register.shelf()).toEqual({ Water: 9, Shaker: 4 });
  await owner.goto('/shop/products');
  await row(owner, 'Water').getByRole('link', { name: 'History' }).click();
  await expect(row(owner, 'Sold').filter({ hasText: '−2' })).toContainText('Square');
  await expect(row(owner, 'Sold').filter({ hasText: '−1' })).toContainText('Olive Owner');
});

test('a gym keeps its products in OpenJim: decides what is the same, puts back what was deleted, and leaves one out', async ({ owner, gym }) => {
  await gym.takePayments();
  const { id: locationId } = await gym.addLocation();
  await gym.addProduct(locationId, 'Protein bar', [{ priceAmount: 350 }], 8);
  const register = await Register.open(gym);
  const first = await register.addItem('Protein bar', 350, 5);
  await register.addItem('PROTEIN BAR', 300, 1);
  await ok(gym.owner.api.PUT('/v1/orgs/{orgId}/commerce/{provider}/keys', { params: { path: { orgId: gym.id, provider: 'square' } }, body: { credentials: register.keys } }));

  await owner.setViewportSize(PHONE);
  await owner.goto('/shop/products');
  await owner.getByRole('link', link('Square')).click();
  await owner.getByRole('radio', { name: /^In OpenJim/ }).check();
  await owner.getByRole('button', { name: 'See what would change' }).click();
  await expect(owner.getByRole('region', { name: 'What would change' })).toContainText('1 left for you to decide afterwards');
  await expectNoSidewaysScroll(owner);
  await owner.getByRole('button', { name: 'Connect' }).click();

  const question = owner.getByRole('list', { name: 'Needs you' }).getByRole('listitem').filter({ hasText: 'could be more than one item in Square' });
  await expect(question).toBeVisible();
  await expectNoSidewaysScroll(owner);
  await chooseOption(question.getByLabel('It is the same as'), 'Protein bar');
  await question.getByRole('button', { name: 'Link them' }).click();
  await expect(question).toBeHidden();
  await expect.poll(() => register.shelf()).toEqual({ 'Protein bar': 8, 'PROTEIN BAR': 1 });

  await register.rename(first.id, 'Snack');
  await expect(async () => {
    await owner.reload();
    await expect(item(owner, 'Protein bar was changed in Square, and changed back')).toBeVisible({ timeout: 1000 });
  }).toPass();
  await register.deleteItem(first.id);
  const deleted = owner.getByRole('list', { name: 'Needs you' }).getByRole('listitem').filter({ hasText: 'Protein bar was deleted in Square.' });
  await expect(async () => {
    await owner.reload();
    await expect(deleted).toBeVisible({ timeout: 1000 });
  }).toPass();
  await deleted.getByRole('button', { name: 'Add it to Square' }).click();
  await expect.poll(() => register.shelf()).toEqual({ 'Protein bar': 8, 'PROTEIN BAR': 1 });

  await owner.getByRole('button', { name: 'Leave it out' }).click();
  await dialog(owner).getByRole('button', { name: 'Leave it out' }).click();
  await expect(owner.getByText('Left out', { exact: true })).toBeVisible();
  await expectNoSidewaysScroll(owner);
  await owner.getByRole('button', { name: 'Disconnect' }).click();
  await dialog(owner).getByRole('button', { name: 'Disconnect' }).click();
  await expect(owner.getByRole('heading', { name: 'Connect', exact: true })).toBeVisible();
  await expect(owner.getByRole('radio', { name: /^In OpenJim/ })).not.toBeChecked();
});
