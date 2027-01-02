import { apiPath, chooseOption, expect, test } from '../support/test.ts';
import { alert, dialog, item, row } from '../support/web.ts';

test('add a product with variants, receive stock, correct it, and see each change', async ({ owner, gym }) => {
  await gym.addLocation();
  await owner.goto('/shop/products');
  await owner.getByRole('button', { name: 'Categories' }).click();
  await dialog(owner).getByLabel('New category').fill('Clothing');
  await dialog(owner).getByRole('button', { name: 'Add', exact: true }).click();
  await expect(item(owner, 'Remove').getByLabel('Name of Clothing')).toBeVisible();
  await dialog(owner).getByRole('button', { name: 'Close' }).click();

  await owner.getByRole('button', { name: 'Add product' }).first().click();
  await dialog(owner).getByLabel('Name').fill('Hoodie');
  await chooseOption(dialog(owner).getByLabel('Category'), 'Clothing');
  await dialog(owner).getByLabel('Price (USD)').fill('45');
  await dialog(owner).getByLabel('Size').fill('M');
  await dialog(owner).getByLabel('Low at').fill('1');
  await dialog(owner).getByRole('button', { name: 'Add a variant' }).click();
  await dialog(owner).getByLabel('Price (USD)').last().fill('47.50');
  await dialog(owner).getByLabel('Size').last().fill('L');
  await dialog(owner).getByRole('button', { name: 'Add product' }).click();
  await expect(dialog(owner)).toBeHidden();
  await expect(row(owner, 'Hoodie')).toContainText('$45.00, $47.50');

  await row(owner, 'Hoodie').getByRole('button', { name: 'Change stock' }).click();
  await dialog(owner).getByLabel('M', { exact: true }).fill('3');
  await dialog(owner).getByLabel('L', { exact: true }).fill('5');
  await dialog(owner).getByRole('button', { name: 'Add to stock' }).click();
  await expect(row(owner, 'Hoodie')).toContainText('L: 5');

  await row(owner, 'Hoodie').getByRole('button', { name: 'Change stock' }).click();
  await chooseOption(dialog(owner).getByLabel('What happened'), 'The number is wrong');
  await dialog(owner).getByLabel('Change', { exact: true }).fill('-2');
  await dialog(owner).getByRole('button', { name: 'Correct' }).click();
  await expect(alert(dialog(owner))).toContainText('Give a reason');
  await dialog(owner).getByLabel('Reason').fill('Damaged');
  await dialog(owner).getByRole('button', { name: 'Correct' }).click();
  await expect(row(owner, 'Hoodie')).toContainText('M: 1 Low');
  await owner.getByLabel('Show').selectOption('low');
  await row(owner, 'Hoodie').getByRole('link', { name: 'History' }).click();
  await expect(row(owner, 'Hoodie')).toHaveCount(2);
  await expect(row(owner, 'Damaged')).toContainText('−2');
  await expect(row(owner, 'Received')).toContainText('+3');

  await owner.goto('/shop/products');
  await row(owner, 'Hoodie').getByRole('button', { name: 'Edit' }).click();
  await dialog(owner).getByLabel('On sale').uncheck();
  await dialog(owner).getByRole('button', { name: 'Save changes' }).click();
  await expect(row(owner, 'Hoodie')).toHaveCount(0);
  await owner.getByLabel('Show').selectOption('gone');
  await expect(row(owner, 'Hoodie')).toBeVisible();
});

test('take one of two back: it is in stock again, and the day and the invoice show the refund', async ({ owner, gym }) => {
  await gym.takePayments();
  const { id: locationId } = await gym.addLocation();
  await gym.addProduct(locationId, 'Water', [{ priceAmount: 250 }], 5);
  const { id } = await gym.addPerson('Alex', 'Member');
  await gym.addCard(id);
  await owner.goto('/till');
  const water = owner.getByRole('region', { name: 'Products', exact: true }).getByRole('button', { name: 'Water' });
  await water.click();
  await water.click();
  await owner.getByLabel('Find a product or a member').fill('alex');
  await owner.getByRole('list', { name: 'People found' }).getByRole('button').click();
  await owner.getByRole('button', { name: /^Charge \$5\.00/ }).click();
  await owner.getByRole('link', { name: 'Open the sale' }).click();

  await owner.getByRole('button', { name: 'Take back', exact: true }).click();
  await dialog(owner).getByLabel('How many come back').fill('3');
  await dialog(owner).getByRole('button', { name: 'Take back and refund' }).click();
  await expect(dialog(owner)).toBeVisible();
  await dialog(owner).getByLabel('How many come back').fill('1');
  await dialog(owner).getByRole('button', { name: 'Take back and refund' }).click();
  await expect(owner.getByText('$2.50 is on its way back to the card.')).toBeVisible();
  await expect(owner.getByText('Partly refunded')).toBeVisible();

  await owner.getByRole('link', { name: 'Open the invoice' }).click();
  await expect(row(owner, 'Water')).toContainText('1 returned');
  await expect(row(owner, 'Fake provider (test)')).toContainText('Partly refunded');

  await owner.goto('/shop');
  await expect(row(owner, 'Stored payment method')).toContainText('$5.00');
  await expect(row(owner, 'Stored payment method').getByRole('cell').last()).toHaveText('$2.50');
  await owner.goto('/shop/products');
  await expect(row(owner, 'Water')).toContainText('4');
});

test('a stocktake waits for the locations, and asks for one only where there is none', async ({ owner, gym }) => {
  await owner.goto('/shop/stocktakes');
  await owner.getByRole('button', { name: 'Start a stocktake' }).click();
  await expect(dialog(owner)).toContainText('Add one in Settings first');

  await gym.addLocation();
  await owner.route(apiPath('/orgs/*/locations'), async (route) => {
    await new Promise((done) => setTimeout(done, 800));
    await route.continue();
  });
  await owner.reload();
  await owner.getByRole('button', { name: 'Start a stocktake' }).click();
  await dialog(owner).getByRole('button', { name: 'Start counting' }).click();
  await expect(owner).toHaveURL(/\/shop\/stocktakes\/./);
});

test('a stocktake corrects the stock by the difference', async ({ owner, gym }) => {
  const { id: locationId } = await gym.addLocation();
  await gym.addProduct(locationId, 'Water', [{ priceAmount: 250, barcode: '036000291452' }], 5);
  await gym.addProduct(locationId, 'Protein bar', [{ priceAmount: 300 }], 7);
  await gym.addProduct(locationId, 'Towel', [{ priceAmount: 900 }], 2);
  await owner.goto('/shop/stocktakes');
  await owner.getByRole('button', { name: 'Start a stocktake' }).click();
  await dialog(owner).getByRole('button', { name: 'Start counting' }).click();
  const box = owner.getByLabel('Counted: Protein bar');
  await box.fill('6');
  await box.press('Enter');
  await expect(row(owner, 'Protein bar')).toContainText('−1');
  // Two of the same are two, even when the first is still being written down.
  await owner.route(apiPath('/orgs/*/stocktakes/*/counts/*'), async (route) => {
    await new Promise((done) => setTimeout(done, 400));
    await route.continue();
  });
  for (let i = 0; i < 2; i++) {
    await owner.keyboard.type('036000291452');
    await owner.keyboard.press('Enter');
  }
  await expect(owner.getByText('Water: 2')).toBeVisible();
  await expect(row(owner, 'Water')).toContainText('−3');
  await owner.getByRole('button', { name: 'Finish' }).click();
  await expect(dialog(owner)).toContainText('The stock of 2 items is corrected. 1 not counted stays as before.');
  await dialog(owner).getByRole('button', { name: 'Finish and correct the stock' }).click();
  await expect(owner.getByText('This stocktake is finished')).toBeVisible();
  await owner.goto('/shop/products');
  await expect(row(owner, 'Protein bar')).toContainText('6');
  await expect(row(owner, 'Water')).toContainText('2');
  await owner.goto('/shop/stock');
  await expect(row(owner, 'Stocktake')).toHaveCount(2);
});
