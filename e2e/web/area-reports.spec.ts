import { readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import { expectSent } from '../support/outbox.ts';
import { expectNoSidewaysScroll, expect, test } from '../support/test.ts';
import { dialog, PHONE, row } from '../support/web.ts';

const HOUR = 3_600_000;

/** The figure at the top of a report with this name. */
const figure = (page: Page, label: string) => page.getByRole('term').filter({ hasText: label }).first().locator('..');

async function csvOf(page: Page, table: string): Promise<string> {
  const download = page.waitForEvent('download');
  await page.getByRole('link', { name: `Download CSV: ${table}` }).click();
  return (await readFile(await (await download).path(), 'utf8')).replace('\uFEFF', '');
}

test('a product gets a cost, and its sales a margin', async ({ owner, gym }) => {
  const location = await gym.addLocation();
  const product = await gym.addProduct(location.id, 'Shaker', [{ priceAmount: 1000 }]);
  await owner.goto('/shop/products');
  await row(owner, 'Shaker').getByRole('button', { name: 'Edit' }).click();
  await dialog(owner).getByLabel('Cost (USD)').fill('4.x');
  await dialog(owner).getByRole('button', { name: 'Save changes' }).click();
  await expect(dialog(owner)).toContainText('Enter a cost, or leave it empty.');
  await dialog(owner).getByLabel('Cost (USD)').fill('4.50');
  await dialog(owner).getByRole('button', { name: 'Save changes' }).click();
  await expect(dialog(owner)).toBeHidden();
  await gym.sellProduct(location.id, product.variants[0]!.id, 2, 2000);

  await owner.goto('/reports/shop');
  await expect(figure(owner, 'Net sales')).toContainText('$20.00');
  await expect(figure(owner, 'Margin')).toContainText('$11.00');
  await expect(owner.getByText('Net sales minus the cost of goods, over the units that had a cost when they were sold.').first()).toBeVisible();
  expect(await csvOf(owner, 'Margin by product')).toBe('Product,Currency,Margin,Margin rate (%),Net sales,Cost of goods,Units without a cost\r\nShaker,USD,11.00,55,20.00,9.00,0\r\n');
  expect(await csvOf(owner, 'Stock on hand')).toBe('Product,Currency,On hand,Stock at list price,Stock at cost\r\nShaker,USD,8,80.00,36.00\r\n');
});

test('leads, appointments, coaches and messages each have a report', async ({ owner, gym, open }) => {
  const location = await gym.addLocation();
  const coach = await gym.addCoach('Casey Coach', location.id);
  await gym.addPerson('Lena', 'Lead', { status: 'lead', leadSource: 'Instagram' });
  await gym.addPerson('Omar', 'Lead', { status: 'lead', leadSource: 'Instagram' });
  await gym.addClass(location.id, 'Morning WOD', new Date(Date.now() - 3 * HOUR), 8, coach.userId);
  const type = await gym.addAppointmentType('Intake');
  const client = await gym.addPerson('Cleo', 'Client');
  await gym.bookAppointment({ personId: client.id, typeId: type.id, coachUserId: coach.userId, locationId: location.id, startsAt: new Date(Date.now() - 90 * 60_000) });
  await gym.allowMarketing();
  await gym.write(client.id, 'See you soon');

  await owner.goto('/reports/leads');
  await expect(figure(owner, 'New leads')).toContainText('2');
  expect(await csvOf(owner, 'By source')).toBe('Source,New leads,Contacted,Booked a trial,Joined,Conversion (%),Lost\r\nInstagram,2,0,0,0,0,0\r\n');

  const tab = (name: string) => owner.getByRole('navigation', { name: 'Reports' }).getByRole('link', { name, exact: true });
  await tab('Appointments').click();
  await expect(row(owner, 'Intake')).toBeVisible();
  expect(await csvOf(owner, 'By coach')).toMatch(/\r\nCasey Coach,1,0,0,0,,1\r\n$/);
  await tab('Coaches').click();
  // The report before has a row of that name too.
  await expect(owner).toHaveURL(/\/reports\/coaches/);
  await expect(row(owner, 'Casey Coach')).toBeVisible();
  expect(await csvOf(owner, 'By coach')).toMatch(/\r\nCasey Coach,USD,2,1,1,0,0\.00,2\r\n$/);

  await expectSent(client.email!, 'See you soon');
  await tab('Messages').click();
  await expect(row(owner, 'Written by hand')).toBeVisible();
  expect(await csvOf(owner, 'By template')).toContain('\r\nWritten by hand,Email,1,');

  // A coach sees how the shop sells, but neither its money nor anyone's pay.
  const page = await open(coach);
  await page.goto('/reports/shop');
  await expect(figure(page, 'Units sold')).toBeVisible();
  await expect(page.getByText('Net sales')).toHaveCount(0);
  await expect(page.getByRole('navigation', { name: 'Reports' }).getByRole('link', { name: 'Coaches' })).toHaveCount(0);

  await owner.setViewportSize(PHONE);
  for (const report of ['leads', 'shop', 'appointments', 'coaches', 'messages']) {
    await owner.goto(`/reports/${report}`);
    await expect(owner.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(owner.getByRole('navigation', { name: 'Reports' }).locator('[aria-current]')).toBeInViewport({ ratio: 0.9 });
    await expectNoSidewaysScroll(owner);
  }
});
