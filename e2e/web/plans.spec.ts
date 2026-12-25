import { expect, test } from '../support/test.ts';
import { alert, dialog, row } from '../support/web.ts';

test('create each kind of plan; prices are exact', async ({ owner }) => {
  await owner.goto('/plans');
  await expect(owner.getByText('No plans yet')).toBeVisible();
  const create = async (fill: () => Promise<void>) => {
    await owner.getByRole('button', { name: 'New plan' }).first().click();
    await fill();
    await dialog(owner).getByRole('button', { name: 'Create plan' }).click();
  };
  const field = (label: string | RegExp) => dialog(owner).getByLabel(label);

  await create(async () => {
    await field('Name').fill('Weekly');
    await field(/^Price/).fill('19.999');
  });
  await expect(alert(dialog(owner))).toContainText('Enter the price as a number');
  // 4.35 * 100 is 434.99999999999994 in floating point.
  await field(/^Price/).fill('4.35');
  await dialog(owner).getByLabel('Period', { exact: true }).selectOption('week');
  await field(/^Credits per billing period/).fill('3');
  await dialog(owner).getByRole('button', { name: 'Create plan' }).click();
  await expect(row(owner, 'Weekly')).toContainText('$4.35');
  await expect(row(owner, 'Weekly')).toContainText('Billed every week · 3 classes per period');

  await create(async () => {
    await field('Type').selectOption('pack');
    await field('Name').fill('10 Class Pack');
    await field(/^Price/).fill('120');
    await field(/^Credits/).fill('10');
    await field(/^Days until unused credits expire/).fill('90');
  });
  await expect(row(owner, '10 Class Pack')).toContainText('$120.00');
  await expect(row(owner, '10 Class Pack')).toContainText('10 classes · expires after 90 days');

  await create(async () => {
    await field('Type').selectOption('drop_in');
    await field('Name').fill('Visit');
    await field(/^Price/).fill('15');
  });
  await expect(row(owner, 'Visit')).toContainText('$15.00');
});

test('edit a plan and take it off sale', async ({ owner, gym }) => {
  await gym.addMonthlyPlan('Monthly', 435);
  await owner.goto('/plans');
  await row(owner, 'Monthly').getByRole('button', { name: 'Edit' }).click();
  await expect(dialog(owner).getByLabel(/^Price/)).toHaveValue('4.35');
  await dialog(owner).getByLabel('Name').fill('Monthly Plus');
  await dialog(owner).getByLabel(/^Price/).fill('1005.10');
  await dialog(owner).getByRole('button', { name: 'Save changes' }).click();
  await expect(row(owner, 'Monthly Plus')).toContainText('$1,005.10');

  await row(owner, 'Monthly Plus').getByRole('button', { name: 'Stop selling' }).click();
  await dialog(owner).getByRole('button', { name: 'Stop selling' }).click();
  await expect(row(owner, 'Monthly Plus')).toContainText('Not for sale');
  await row(owner, 'Monthly Plus').getByRole('button', { name: 'Sell again' }).click();
  await expect(row(owner, 'Monthly Plus')).toContainText('For sale');
});
