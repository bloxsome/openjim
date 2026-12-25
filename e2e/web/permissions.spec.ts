import { expect, test } from '../support/test.ts';
import { alert, nav, row } from '../support/web.ts';

test('a coach sees only what the role allows, is told when refused, and gains access when promoted', async ({ owner, open, gym }) => {
  await gym.addMonthlyPlan();
  const { id: robin } = await gym.addPerson('Robin', 'Regular');
  const coach = await open(await gym.addStaff('Coach', 'Casey Coach'));

  await coach.goto('/');
  await expect(nav(coach, 'People')).toBeVisible();
  await expect(nav(coach, 'Billing')).toHaveCount(0);
  await expect(coach.getByText('Invoices to collect')).toHaveCount(0);

  await nav(coach, 'People').click();
  await expect(coach.getByRole('link', { name: 'Robin Regular' })).toBeVisible();
  await expect(coach.getByRole('button', { name: 'Add person' })).toHaveCount(0);
  await coach.goto(`/people/${robin}`);
  await expect(coach.getByRole('tab', { name: 'Overview' })).toBeVisible();
  for (const tab of ['Memberships', 'Messages']) await expect(coach.getByRole('tab', { name: tab })).toHaveCount(0);
  await expect(coach.getByRole('button', { name: 'Edit details' })).toHaveCount(0);

  await nav(coach, 'Plans').click();
  await expect(coach.getByText('Monthly Unlimited')).toBeVisible();
  await expect(coach.getByRole('button', { name: 'New plan' })).toHaveCount(0);
  await nav(coach, 'Settings').click();
  await expect(coach.getByText('You do not have permission to change this').first()).toBeVisible();
  await expect(coach.getByRole('button', { name: 'New role' })).toHaveCount(0);

  await coach.goto('/billing');
  await expect(alert(coach)).toContainText('You do not have permission to do this');
  await coach.goto('/messages');
  await expect(coach.getByText('Your role does not let you see messages')).toBeVisible();

  await owner.goto('/settings');
  const saved = owner.waitForResponse((r) => r.request().method() === 'PATCH' && r.ok());
  await owner.getByLabel('Role for Casey Coach').selectOption({ label: 'Front desk' });
  await saved;
  await expect(row(owner, 'Casey Coach')).toBeVisible();
  await coach.goto('/');
  await expect(nav(coach, 'Billing')).toBeVisible();
});

test('an admin is not offered to change colleagues who can do more', async ({ open, gym }) => {
  const role = { name: 'Treasurer', permissions: ['member.read', 'payments.configure'] };
  expect((await gym.owner.api.POST('/v1/orgs/{orgId}/roles', { params: { path: { orgId: gym.id } }, body: role })).response.ok).toBe(true);
  await gym.addStaff('Treasurer', 'Tracy Treasurer');
  await gym.addStaff('Coach', 'Casey Coach');
  const admin = await open(await gym.addStaff('Admin', 'Ada Admin'));
  await admin.goto('/settings');
  await expect(admin.getByLabel('Role for Casey Coach')).toBeVisible();
  await expect(row(admin, 'Casey Coach').getByRole('button', { name: 'Remove' })).toBeVisible();
  for (const name of ['Tracy Treasurer', 'Olive Owner']) {
    await expect(row(admin, name)).toBeVisible();
    await expect(admin.getByLabel(`Role for ${name}`)).toHaveCount(0);
    await expect(row(admin, name).getByRole('button')).toHaveCount(0);
  }
});

test('front desk may send messages but not change templates or automations', async ({ open, gym }) => {
  const desk = await open(await gym.addStaff('Front desk'));
  await desk.goto('/messages/templates');
  await expect(desk.getByText('Built-in messages')).toBeVisible();
  await expect(desk.getByRole('switch').first()).toBeDisabled();
  await desk.getByRole('link', { name: 'Refund' }).click();
  await expect(desk.getByText('Your role does not let you change templates.')).toBeVisible();
  await expect(desk.frameLocator('iframe[title="Email preview"]').locator('body')).toContainText('We refunded $50.00');
  await expect(desk.getByRole('button', { name: 'Save template' })).toHaveCount(0);
  await desk.goto('/messages/broadcasts');
  await expect(desk.getByRole('link', { name: 'New broadcast' })).toBeVisible();
  await desk.goto('/messages/automations');
  await expect(desk.getByText('No automations yet')).toBeVisible();
  await expect(desk.getByRole('link', { name: 'Start empty' })).toHaveCount(0);
});
