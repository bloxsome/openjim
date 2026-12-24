import { readFile } from 'node:fs/promises';
import { expectNoSidewaysScroll, expect, test } from '../support/test.ts';
import { dialog, nav, row } from '../support/web.ts';

const HOUR = 3_600_000;

test('the dashboard, the report and its file show the same money', async ({ owner, gym }) => {
  const plan = await gym.addMonthlyPlan();
  await gym.sell((await gym.addPerson('Robin', 'Regular')).id, plan.id);
  await gym.sell((await gym.addPerson('Jamie')).id, plan.id);

  await owner.goto('/');
  const figures = owner.getByRole('region', { name: 'How the gym is doing' });
  await expect(figures).toContainText('$99.98');
  await figures.getByRole('link', { name: 'Net revenue' }).click();
  await expect(owner.getByRole('heading', { name: 'Revenue', exact: true })).toBeVisible();
  await expect(owner.getByText('Collected minus refunded, sales tax included.').first()).toBeVisible();
  await expect(row(owner, 'Monthly Unlimited')).toContainText('$99.98');

  const download = owner.waitForEvent('download');
  await owner.getByRole('link', { name: 'Download CSV: Revenue by plan' }).click();
  expect(await readFile(await (await download).path(), 'utf8')).toBe('\uFEFFPlan,Currency,Collected,Refunded,Net revenue\r\nMonthly Unlimited,USD,99.98,0.00,99.98\r\n');

  // The chart can be read with the keyboard.
  const chart = owner.getByRole('img', { name: /Revenue over time/ });
  await chart.focus();
  await owner.keyboard.press('ArrowRight');
  await expect(owner.getByRole('img', { name: /Net revenue \$99\.98/ })).toBeVisible();

  // Choices are in the address: they survive a reload and hold for the other reports.
  await owner.getByLabel('Period').selectOption('this_month');
  await expect(owner).toHaveURL(/period=this_month/);
  await owner.reload();
  await expect(owner.getByLabel('Period')).toHaveValue('this_month');
  await owner.getByRole('navigation', { name: 'Reports' }).getByRole('link', { name: 'Members' }).click();
  await expect(owner).toHaveURL(/\/reports\/membership\?period=this_month/);
  await expect(owner.getByText('People whose first ever recurring membership began.').first()).toBeVisible();
  await expect(row(owner, 'Monthly Unlimited')).toContainText('2');
});

test('a coach sees attendance but no money', async ({ gym, open }) => {
  const location = await gym.addLocation();
  await gym.addClass(location.id, 'Morning WOD', new Date(Date.now() - 3 * HOUR));
  const coach = await open(await gym.addStaff('Coach'));
  await coach.goto('/');
  await expect(coach.getByText('Active members').first()).toBeVisible();
  await expect(coach.getByText('Net revenue')).toHaveCount(0);
  await nav(coach, 'Reports').click();
  await expect(coach).toHaveURL(/\/reports\/membership/);
  await expect(coach.getByRole('link', { name: 'Revenue', exact: true })).toHaveCount(0);
  await coach.goto('/reports/revenue');
  await expect(coach.getByText('Your role does not let you see this report')).toBeVisible();
  await coach.goto('/reports/attendance');
  await expect(row(coach, /^Morning WOD, /)).toBeVisible();
});

test('staff choose the summary email, and say why a membership is canceled', async ({ owner, gym }) => {
  const person = await gym.addPerson('Robin');
  await gym.sell(person.id, (await gym.addMonthlyPlan()).id);
  await owner.goto('/reports');
  await owner.getByRole('button', { name: 'Get by email' }).click();
  await dialog(owner).getByLabel('How often').selectOption('weekly');
  await dialog(owner).getByRole('button', { name: 'Save' }).click();
  await expect(dialog(owner)).toHaveCount(0);
  await owner.getByRole('button', { name: 'Get by email' }).click();
  await expect(dialog(owner).getByLabel('How often')).toHaveValue('weekly');

  await owner.goto(`/people/${person.id}`);
  await owner.getByRole('tab', { name: 'Memberships' }).click();
  await owner.getByRole('button', { name: 'Cancel at period end' }).click();
  await dialog(owner).getByLabel('Reason (optional)').selectOption({ label: 'Moving away' });
  const sent = owner.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/cancel'));
  await dialog(owner).getByRole('button', { name: 'Cancel at period end' }).click();
  expect((await sent).postDataJSON()).toEqual({ atPeriodEnd: true, reason: 'moving' });
  await expect(row(owner, 'Monthly Unlimited')).toContainText('Ends at period end');
});

test('reports fit a phone', async ({ owner, gym }) => {
  await gym.sell((await gym.addPerson('Robin')).id, (await gym.addMonthlyPlan()).id);
  await owner.setViewportSize({ width: 390, height: 844 });
  for (const report of ['revenue', 'membership', 'attendance', 'workouts']) {
    await owner.goto(`/reports/${report}`);
    await expect(owner.getByRole('link', { name: /^Download CSV/ }).first()).toBeVisible();
    await expectNoSidewaysScroll(owner);
  }
});
