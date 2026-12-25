import { chooseOption, expect, loseNextAnswer, test } from '../support/test.ts';
import { alert, dialog, item, row } from '../support/web.ts';

test('sell a membership on a saved card; the invoice is paid', async ({ owner, gym }) => {
  await gym.takePayments();
  await gym.addMonthlyPlan();
  const { id } = await gym.addPerson('Alex', 'Member');
  await owner.goto(`/people/${id}?tab=memberships`);
  await owner.getByLabel('Test payment method').selectOption('pm_fake_ok');
  await owner.getByRole('button', { name: 'Save test payment method' }).click();
  await expect(item(owner, 'Test card: always succeeds').getByRole('button', { name: 'Remove' })).toBeVisible();

  await owner.getByRole('button', { name: 'Sell a plan' }).click();
  await chooseOption(dialog(owner).getByLabel('Plan'), 'Monthly Unlimited');
  await chooseOption(dialog(owner).getByLabel('Payment'), 'Test card: always succeeds');
  await dialog(owner).getByRole('button', { name: 'Sell for $49.99' }).click();
  await expect(dialog(owner)).toBeHidden();
  await expect(row(owner, 'Monthly Unlimited')).toContainText('Active');
  await expect(row(owner, 'Monthly Unlimited')).toContainText('Renews');

  await owner.goto('/billing');
  await expect(row(owner, 'Alex Member')).toContainText('Paid');
  await row(owner, 'Alex Member').getByRole('link', { name: 'Monthly Unlimited' }).click();
  await expect(owner.getByRole('heading', { level: 1, name: /Monthly Unlimited · \$49\.99/ })).toBeVisible();
  await expect(row(owner, 'Fake provider (test)')).toContainText('Succeeded');
});

test('a declined card sells nothing and says so', async ({ owner, gym }) => {
  await gym.takePayments();
  await gym.addPack();
  const { id } = await gym.addPerson('Alex', 'Member');
  await owner.goto(`/people/${id}?tab=memberships`);
  await owner.getByLabel('Test payment method').selectOption('pm_fake_decline');
  await owner.getByRole('button', { name: 'Save test payment method' }).click();
  await expect(item(owner, 'Test card: always declined')).toBeVisible();
  await owner.getByRole('button', { name: 'Sell a plan' }).click();
  await chooseOption(dialog(owner).getByLabel('Plan'), '10 Class Pack');
  await chooseOption(dialog(owner).getByLabel('Payment'), 'Test card: always declined');
  await dialog(owner).getByRole('button', { name: 'Sell for $120.00' }).click();
  await expect(alert(dialog(owner))).toContainText('The payment was declined');
  await dialog(owner).getByRole('button', { name: 'Cancel' }).click();
  await expect(owner.getByText('No memberships yet')).toBeVisible();

  await owner.goto('/billing');
  await expect(row(owner, '10 Class Pack')).toContainText('Void');
  await owner.getByRole('tab', { name: 'Paid', exact: true }).click();
  await expect(row(owner, '10 Class Pack')).toHaveCount(0);
});

test('a membership can be sold for cash, set to end, resumed and canceled now', async ({ owner, gym }) => {
  await gym.addMonthlyPlan();
  const { id } = await gym.addPerson('Robin', 'Regular');
  await owner.goto(`/people/${id}?tab=memberships`);
  await owner.getByRole('button', { name: 'Sell a plan' }).click();
  await chooseOption(dialog(owner).getByLabel('Plan'), 'Monthly Unlimited');
  await dialog(owner).getByLabel('Note (optional)').fill('cash');
  await dialog(owner).getByRole('button', { name: 'Sell for $49.99' }).click();
  const membership = row(owner, 'Monthly Unlimited');
  await expect(membership).toContainText('Active');

  await membership.getByRole('button', { name: 'Cancel at period end' }).click();
  await dialog(owner).getByRole('button', { name: 'Cancel at period end' }).click();
  await expect(membership).toContainText('Ends at period end');
  await membership.getByRole('button', { name: 'Resume' }).click();
  await expect(membership).toContainText('Renews');
  await membership.getByRole('button', { name: 'Cancel now' }).click();
  await expect(dialog(owner)).toContainText('Nothing is refunded automatically');
  await dialog(owner).getByRole('button', { name: 'Cancel now' }).click();
  await expect(membership).toContainText('Canceled');
});

test('refund part of a payment, then the rest, and never more than was paid', async ({ owner, gym }) => {
  const { id } = await gym.addPerson('Robin', 'Regular');
  const { invoice } = await gym.sell(id, (await gym.addMonthlyPlan('Monthly', 100_510)).id);
  await owner.goto(`/billing/${invoice.id}`);
  const amount = dialog(owner).getByLabel(/^Amount to refund/);
  const refund = dialog(owner).getByRole('button', { name: 'Refund', exact: true });
  await owner.getByRole('button', { name: 'Refund' }).click();
  await expect(dialog(owner)).toContainText('This money was taken outside OpenJim');
  await amount.fill('2000');
  await refund.click();
  await expect(alert(dialog(owner))).toContainText('At most $1,005.10 of this payment can still be refunded.');
  await amount.fill('5.10');
  await dialog(owner).getByLabel('Reason (optional)').fill('goodwill');
  await refund.click();
  await expect(row(owner, 'Outside OpenJim')).toContainText('Partly refunded');

  await owner.getByRole('button', { name: 'Refund' }).click();
  await expect(amount).toHaveValue('1000.00');
  await refund.click();
  await expect(row(owner, 'Outside OpenJim').getByText('Refunded', { exact: true })).toBeVisible();
  await owner.getByRole('button', { name: 'Refund' }).click();
  await expect(dialog(owner)).toContainText('There is no completed payment left to refund');
});

test('selling again after a lost answer sells the plan once', async ({ owner, gym }) => {
  await gym.addPack();
  const { id } = await gym.addPerson('Alex', 'Member');
  await owner.goto(`/people/${id}?tab=memberships`);
  await owner.getByRole('button', { name: 'Sell a plan' }).click();
  await loseNextAnswer(owner, '/orgs/*/people/*/subscriptions');
  const sell = dialog(owner).getByRole('button', { name: 'Sell for $120.00' });
  await sell.click();
  await expect(alert(dialog(owner))).toContainText('Could not reach the server');
  await sell.click();
  await expect(dialog(owner)).toBeHidden();
  await expect(row(owner, '10 Class Pack')).toHaveCount(1);
  await owner.getByRole('button', { name: 'Sell a plan' }).click();
  await sell.click();
  await expect(row(owner, '10 Class Pack')).toHaveCount(2);
});

test('a refund whose answer is lost is made once when it is sent again', async ({ owner, gym }) => {
  const plan = await gym.addMonthlyPlan();
  const { id } = await gym.addPerson('Alex', 'Member');
  const { invoice } = await gym.sell(id, plan.id);
  await owner.goto(`/billing/${invoice.id}`);
  await owner.getByRole('button', { name: 'Refund' }).click();
  await dialog(owner).getByLabel('Amount to refund (USD)').fill('10');
  await loseNextAnswer(owner, '/orgs/*/payments/*/refund');
  await dialog(owner).getByRole('button', { name: 'Refund' }).click();
  await expect(alert(dialog(owner))).toContainText('Could not reach the server');
  await dialog(owner).getByRole('button', { name: 'Refund' }).click();
  await expect(dialog(owner)).toBeHidden();
  await expect(row(owner, 'Outside OpenJim')).toContainText('$10.00');
});

test('a refund corrected after a lost answer says that the first went through, and is not added to it', async ({ owner, gym }) => {
  const plan = await gym.addMonthlyPlan();
  const { id } = await gym.addPerson('Alex', 'Member');
  const { invoice } = await gym.sell(id, plan.id);
  await owner.goto(`/billing/${invoice.id}`);
  await owner.getByRole('button', { name: 'Refund' }).click();
  const amount = dialog(owner).getByLabel('Amount to refund (USD)');
  const refund = dialog(owner).getByRole('button', { name: 'Refund' });
  await amount.fill('40');
  await loseNextAnswer(owner, '/orgs/*/payments/*/refund');
  await refund.click();
  await expect(alert(dialog(owner))).toContainText('Could not reach the server');
  await amount.fill('4');
  for (let i = 0; i < 2; i++) {
    const [answer] = await Promise.all([owner.waitForResponse((r) => r.url().endsWith('/refund')), refund.click()]);
    expect(answer.status()).toBe(409);
    await expect(alert(dialog(owner))).toContainText('We already received this, with different details');
  }
  await dialog(owner).getByRole('button', { name: 'Close' }).click();
  await expect(row(owner, 'Outside OpenJim')).toContainText('$40.00');
});
