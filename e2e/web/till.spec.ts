import type { Page } from '@playwright/test';
import { apiPath, expect, expectNoSidewaysScroll, loseNextAnswer, test } from '../support/test.ts';
import type { Gym } from '../support/gym.ts';
import { alert, dialog, item, PHONE, row, scan } from '../support/web.ts';

test.use({ viewport: { width: 1024, height: 768 } });

const cart = (page: Page) => page.getByRole('region', { name: 'Cart' });
const key = (page: Page, name: string) => page.getByRole('region', { name: 'Products', exact: true }).getByRole('button', { name });
const pay = (page: Page, name: string | RegExp) => cart(page).getByRole('button', { name });

async function shop(gym: Gym) {
  await gym.takePayments();
  const { id: locationId } = await gym.addLocation();
  await gym.addProduct(locationId, 'Water', [{ priceAmount: 250, barcode: '036000291452' }], 3);
  await gym.addProduct(locationId, 'T-shirt', [
    { size: 'M', color: 'black', priceAmount: 2500, sku: 'SHIRT-M' },
    { size: 'L', color: 'black', priceAmount: 2500 },
  ]);
  return locationId;
}

test('two items to a member with a stored card take four taps', async ({ owner, open, gym }) => {
  const locationId = await shop(gym);
  const mia = await gym.addMember('Mia', 'Member');
  await gym.sell(mia.personId, (await gym.addMonthlyPlan()).id);
  await gym.addCard(mia.personId);
  await gym.checkIn(mia.personId, locationId);
  await owner.goto('/till');
  let taps = 0;
  const tap = async (name: string, where: ReturnType<typeof key>) => {
    taps += 1;
    await test.step(`tap ${taps}: ${name}`, () => where.click());
  };
  await tap('water', key(owner, 'Water'));
  await tap('shirt', key(owner, 'M, black'));
  await tap('buyer', cart(owner).getByRole('group', { name: 'Just checked in' }).getByRole('button', { name: 'Mia Member' }));
  await tap('charge', pay(owner, /^Charge \$27\.50 to .*4242$/));
  await expect(cart(owner).getByRole('heading', { name: 'Sold for $27.50' })).toBeVisible();
  expect(taps).toBeLessThan(5);

  // The shelf follows, and the next product starts the next sale.
  await expect(key(owner, 'Water')).toContainText('2 left');
  await key(owner, 'Water').click();
  await expect(cart(owner).getByRole('list', { name: 'Items' }).getByRole('listitem')).toHaveCount(1);
  await expect(cart(owner)).toContainText('Walk-in');

  // The member finds it among their invoices.
  const mine = await open(mia);
  await mine.goto('/member/membership');
  await item(mine, 'Water and 1 more').getByRole('button').click();
  await expect(row(mine, 'T-shirt (M, black)')).toContainText('$25.00');
});

test('scan a product, discount it, sell it for cash and email the receipt', async ({ owner, gym }) => {
  await shop(gym);
  await owner.goto('/till');
  await expect(key(owner, 'Water')).toBeVisible();
  await scan(owner, '0036000291452');
  await scan(owner, 'SHIRT-M');
  await scan(owner, '036000291452');
  await expect(cart(owner).getByLabel('Quantity').first()).toHaveText('2');
  await scan(owner, '9999999999999');
  await expect(alert(owner)).toContainText('No product has the code 9999999999999');

  await cart(owner).getByRole('button', { name: 'Discount on T-shirt (M, black)' }).click();
  await dialog(owner).getByLabel('Discount').fill('10%');
  await dialog(owner).getByLabel('Reason').fill('Staff');
  await dialog(owner).getByRole('button', { name: 'Apply' }).click();
  await pay(owner, 'Take $27.50 in cash').click();
  await expect(cart(owner).getByRole('heading', { name: 'Sold for $27.50' })).toBeVisible();
  await cart(owner).getByLabel('Email for a receipt').fill('walk-in@example.com');
  await cart(owner).getByRole('button', { name: 'Email a receipt' }).click();
  await expect(cart(owner)).toContainText('The receipt is on its way to walk-in@example.com');
});

test('a sale whose answer is lost is made once', async ({ owner, gym }) => {
  await shop(gym);
  await owner.goto('/till');
  await key(owner, 'Water').click();
  await expect(pay(owner, 'Take $2.50 in cash')).toBeEnabled();
  await loseNextAnswer(owner, '/orgs/*/sales');
  await pay(owner, 'Take $2.50 in cash').click();
  await expect(cart(owner)).toContainText('It is not known whether this was sold');
  await expect(key(owner, 'Water')).toBeDisabled();
  await pay(owner, 'Check again').click();
  await expect(cart(owner).getByRole('heading', { name: 'Sold for $2.50' })).toBeVisible();
  await expect(key(owner, 'Water')).toContainText('2 left');
});

test('a sale stays unsure when the check is turned away, and is still made once', async ({ owner, gym }) => {
  await shop(gym);
  await owner.goto('/till');
  await key(owner, 'Water').click();
  await loseNextAnswer(owner, '/orgs/*/sales');
  await pay(owner, 'Take $2.50 in cash').click();
  await expect(cart(owner)).toContainText('It is not known whether this was sold');
  await owner.route(apiPath('/orgs/*/sales'), (route) => route.fulfill({ status: 429, json: { error: { code: 'rate_limited', message: 'Too many attempts. Try again shortly.' } } }), { times: 1 });
  await pay(owner, 'Check again').click();
  await expect(alert(owner).filter({ hasText: 'Too many attempts' })).toBeVisible();
  await expect(cart(owner)).toContainText('It is not known whether this was sold');
  await pay(owner, 'Check again').click();
  await expect(cart(owner).getByRole('heading', { name: 'Sold for $2.50' })).toBeVisible();
  await owner.goto('/shop');
  await expect(row(owner, 'Water')).toHaveCount(1);
});

test('a failed reload in the background does not make the till forget a payment it is unsure about', async ({ owner, gym }) => {
  await shop(gym);
  await owner.goto('/till');
  await key(owner, 'Water').click();
  // The first sale goes well, but the shelves it reads again afterwards never arrive.
  let lose: () => void = () => undefined;
  const lost = new Promise<void>((resolve) => (lose = resolve));
  let reads = 0;
  await owner.route(apiPath('/orgs/*/till'), async (route) => {
    if (reads++ > 0) return route.continue();
    await lost;
    await route.abort();
  });
  await pay(owner, 'Take $2.50 in cash').click();
  await expect(cart(owner).getByRole('heading', { name: 'Sold for $2.50' })).toBeVisible();

  await key(owner, 'Water').click();
  await expect(pay(owner, 'Take $2.50 in cash')).toBeEnabled();
  await loseNextAnswer(owner, '/orgs/*/sales');
  await pay(owner, 'Take $2.50 in cash').click();
  await expect(cart(owner)).toContainText('It is not known whether this was sold');
  lose();
  await expect(alert(owner).filter({ hasText: 'Could not reach the server.' })).toBeVisible();
  await expect(cart(owner)).toContainText('It is not known whether this was sold');
  await owner.getByRole('button', { name: 'Try again' }).click();
  await expect(key(owner, 'Water')).toContainText('1 left');

  await pay(owner, 'Check again').click();
  await expect(cart(owner).getByRole('heading', { name: 'Sold for $2.50' })).toBeVisible();
  await owner.goto('/shop');
  await expect(row(owner, 'Water')).toHaveCount(2);
});

test('the location cannot be changed while a payment is unresolved or at the reader', async ({ owner, gym }) => {
  await gym.addReader(await shop(gym), 'fake-reader-wait', 'Slow reader');
  await gym.addLocation('Second Floor');
  await owner.goto('/till');
  const location = owner.getByLabel('Location');
  await location.selectOption({ label: 'Main Floor' });
  await key(owner, 'Water').click();
  await expect(location).toBeEnabled();
  await loseNextAnswer(owner, '/orgs/*/sales');
  await pay(owner, 'Cash').click();
  await expect(cart(owner)).toContainText('It is not known whether this was sold');
  await expect(location).toBeDisabled();
  await pay(owner, 'Check again').click();
  await expect(cart(owner).getByRole('heading', { name: 'Sold for $2.50' })).toBeVisible();
  await expect(location).toBeEnabled();

  await key(owner, 'Water').click();
  await pay(owner, 'Take $2.50 on Slow reader').click();
  await expect(cart(owner)).toContainText('Waiting for the card');
  await expect(location).toBeDisabled();
  await pay(owner, 'Cancel the payment').click();
  await expect(cart(owner).getByRole('heading', { name: 'Not sold' })).toBeVisible();
  await expect(location).toBeEnabled();
});

test('a declined card sells nothing, and another way to pay does', async ({ owner, gym }) => {
  await shop(gym);
  const { id } = await gym.addPerson('Dora', 'Declined');
  await gym.addCard(id, 'pm_fake_decline');
  await owner.goto('/till');
  await key(owner, 'Water').click();
  await owner.getByLabel('Find a product or a member').fill('dora');
  await owner.getByRole('list', { name: 'People found' }).getByRole('button', { name: 'Dora Declined' }).click();
  await pay(owner, /^Charge \$2\.50 to/).click();
  await expect(alert(owner)).toContainText('The payment was declined');
  await expect(key(owner, 'Water')).toContainText('3 left');
  await pay(owner, 'Cash').click();
  await expect(cart(owner).getByRole('heading', { name: 'Sold for $2.50' })).toBeVisible();
});

test.describe('in a browser that writes decimals with a comma', () => {
  test.use({ locale: 'de-DE' });

  test('a discount opens as it was given', async ({ owner, gym }) => {
    await shop(gym);
    await owner.goto('/till');
    await key(owner, 'M, black').click();
    const discount = cart(owner).getByRole('button', { name: 'Discount on T-shirt (M, black)' });
    await discount.click();
    await dialog(owner).getByLabel('Discount').fill('1.50');
    await dialog(owner).getByLabel('Reason').fill('Staff');
    await dialog(owner).getByRole('button', { name: 'Apply' }).click();
    await expect(discount).toContainText('1,50');
    await discount.click();
    await expect(dialog(owner).getByLabel('Discount')).toHaveValue('1.50');
  });
});

test('a card reader is connected in Settings, takes a card, and can be canceled', async ({ owner, gym }) => {
  const locationId = await shop(gym);
  await gym.addReader(locationId, 'fake-reader-wait', 'Slow reader');
  await owner.goto('/settings');
  await owner.getByRole('button', { name: 'Connect a reader' }).click();
  await dialog(owner).getByLabel('Registration code').fill('fake-reader-ok');
  await dialog(owner).getByLabel('Name').fill('Counter');
  await dialog(owner).getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(item(owner, 'Counter')).toContainText('Online');

  await owner.goto('/till');
  await key(owner, 'Water').click();
  await pay(owner, 'Slow reader').click();
  await expect(cart(owner)).toContainText('Waiting for the card');
  await expect(key(owner, 'Water')).toBeDisabled();
  // The sale can also be found, and called off, from the list.
  const list = await owner.context().newPage();
  await list.goto('/shop');
  await row(list, 'At the card reader').getByRole('link', { name: 'Water' }).click();
  await expect(list.getByRole('button', { name: 'Cancel the payment' })).toBeVisible();
  await list.close();
  await pay(owner, 'Cancel the payment').click();
  await expect(alert(owner)).toContainText('The payment was canceled');
  await pay(owner, 'Pay another way').click();
  await pay(owner, 'Counter').click();
  // The buyer takes a moment to find their card.
  await expect(cart(owner).getByRole('heading', { name: 'Sold for $2.50' })).toBeVisible();
  await expect(cart(owner)).toContainText('Paid.');
});

test('without a provider that can drive one, no card reader is offered', async ({ owner, gym }) => {
  const { id } = await gym.addLocation();
  await gym.addProduct(id, 'Water', [{ priceAmount: 250 }]);
  await owner.goto('/till');
  await key(owner, 'Water').click();
  await expect(pay(owner, 'Take $2.50 in cash')).toBeEnabled();
  await expect(pay(owner, /reader/i)).toHaveCount(0);
  await owner.goto('/settings');
  await expect(owner.getByRole('heading', { name: 'Sales tax' })).toBeVisible();
  await expect(owner.getByRole('heading', { name: 'Card readers' })).toHaveCount(0);
});

test('on account: collected with the next renewal', async ({ owner, gym }) => {
  await shop(gym);
  const plan = await gym.addMonthlyPlan();
  const { id } = await gym.addPerson('Alex', 'Member');
  await gym.sell(id, plan.id, (await gym.addCard(id)).id);
  await owner.goto('/till');
  await key(owner, 'Water').click();
  await owner.getByLabel('Find a product or a member').fill('alex');
  await owner.getByRole('list', { name: 'People found' }).getByRole('button').click();
  await pay(owner, /^On account, with the renewal on/).click();
  await expect(cart(owner)).toContainText('It is on Alex’s account and will be charged on');
  await owner.goto('/billing');
  await expect(row(owner, 'Water')).toContainText('On account');
});

test('front desk staff sell, but do not change products', async ({ open, gym }) => {
  await shop(gym);
  const page = await open(await gym.addStaff('Front desk'));
  await page.goto('/till');
  await key(page, 'Water').click();
  await pay(page, 'Take $2.50 in cash').click();
  await cart(page).getByRole('link', { name: 'Open the sale' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Water · $2.50' })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Shop' })).toHaveCount(0);
});

test('on a phone the cart is one tap away', async ({ owner, gym }) => {
  await shop(gym);
  await owner.setViewportSize(PHONE);
  await owner.goto('/till');
  // Also before the price is there, without which the cart is short.
  await owner.route(apiPath('/orgs/*/till/quote'), async (route) => {
    await new Promise((done) => setTimeout(done, 800));
    await route.continue();
  });
  await key(owner, 'Water').click();
  await owner.getByRole('link', { name: 'Go to the cart (1)' }).click();
  await expect(pay(owner, 'Take $2.50 in cash')).toBeInViewport();
  await expectNoSidewaysScroll(owner);
});

test('the sales of one location are not left standing under the name of another', async ({ owner, gym }) => {
  await shop(gym);
  await gym.addLocation('Second Floor');
  await owner.goto('/till');
  await owner.getByLabel('Location').selectOption({ label: 'Main Floor' });
  await key(owner, 'Water').click();
  await pay(owner, 'Take $2.50 in cash').click();
  await expect(cart(owner).getByRole('heading', { name: 'Sold for $2.50' })).toBeVisible();
  await owner.goto('/shop');
  await expect(row(owner, 'Water')).toBeVisible();
  await expect(owner.getByText('$2.50 in 1 sale')).toBeVisible();
  await owner.route(apiPath('/orgs/*/sales'), (route) => route.abort());
  await owner.route(apiPath('/orgs/*/sales/summary'), (route) => route.abort());
  await owner.getByLabel('Location').selectOption({ label: 'Second Floor' });
  await expect(alert(owner)).toHaveCount(2);
  await expect(row(owner, 'Water')).toHaveCount(0);
  await expect(owner.getByText('$2.50 in 1 sale')).toHaveCount(0);
});

test('the navigation is beside the till on a wide screen, and behind Menu on a tablet', async ({ owner, gym }) => {
  await shop(gym);
  await owner.goto('/till');
  const people = owner.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'People' });
  const menu = owner.getByRole('button', { name: 'Menu' });
  await expect(key(owner, 'Water')).toBeVisible();
  await expect(people).toBeHidden();
  await expect(menu).toBeVisible();

  await owner.setViewportSize({ width: 1280, height: 800 });
  await expect(people).toBeVisible();
  await expect(menu).toBeHidden();
  // The cart is still beside the products, and nothing is pushed off the side.
  const [products, basket] = await Promise.all([key(owner, 'Water').boundingBox(), cart(owner).boundingBox()]);
  expect(basket!.x).toBeGreaterThan(products!.x + products!.width);
  await expectNoSidewaysScroll(owner);
  await people.click();
  await expect(owner).toHaveURL(/\/people$/);
});
