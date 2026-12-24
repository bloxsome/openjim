import { expectSent } from '../support/outbox.ts';
import { expect, test } from '../support/test.ts';
import { alert, dialog, row } from '../support/web.ts';

test('a preset starts paused; steps can be edited, moved and removed; unsaved changes are kept safe', async ({ owner, gym }) => {
  await gym.allowMarketing();
  await gym.addPerson('Lou', 'Tester', { status: 'lead' });
  await owner.goto('/messages/automations');
  await owner.getByRole('button', { name: 'Start from a preset' }).click();
  await expect(dialog(owner)).toContainText('It starts paused');
  await dialog(owner).getByRole('listitem').filter({ hasText: 'New lead follow-up' }).getByRole('button', { name: 'Use this' }).click();
  await expect(owner.getByText('Nothing is sent while it is paused.')).toBeVisible();
  await expect(owner.getByTestId('dry-run')).toContainText('1 person would have entered in the last 30 days.');
  const message = (n: number) => owner.getByRole('group', { name: `Message ${n}` });
  await expect(message(3)).toBeVisible();
  await expect(message(4)).toHaveCount(0);
  const address = owner.url();

  await message(2).getByLabel('Wait').fill('x');
  await expect(owner.getByRole('switch', { name: 'Paused' })).toBeDisabled();
  await owner.getByRole('button', { name: 'Save automation' }).click();
  await expect(alert(owner)).toContainText('Message 2: the wait is a whole number');
  await message(2).getByLabel('Wait').fill('5');
  await message(2).getByLabel('Unit').selectOption('hours');
  const moved = await message(2).getByLabel('Template').inputValue();
  await owner.getByRole('button', { name: 'Move message 3 up' }).click();
  await expect(message(3).getByLabel('Template')).toHaveValue(moved);
  await owner.getByRole('button', { name: 'Add a message' }).click();
  await expect(message(4)).toBeVisible();
  await owner.getByRole('button', { name: 'Remove message 4' }).click();
  owner.once('dialog', (d) => void d.dismiss());
  await owner.getByRole('link', { name: '← Automations' }).click();
  await expect(owner).toHaveURL(address);
  await owner.getByRole('button', { name: 'Save automation' }).click();
  await expect(owner.getByText('Automation saved.')).toBeVisible();
  await owner.reload();
  await expect(message(3).getByLabel('Wait')).toHaveValue('5');
  await expect(message(3).getByLabel('Template')).toHaveValue(moved);
});

test('once switched on, new leads enter; only those who agreed get marketing', async ({ owner, gym }) => {
  await gym.allowMarketing();
  await owner.goto('/messages/automations');
  await owner.getByRole('button', { name: 'Start from a preset' }).click();
  await dialog(owner).getByRole('listitem').filter({ hasText: 'New lead follow-up' }).getByRole('button', { name: 'Use this' }).click();
  await owner.getByRole('switch', { name: 'Paused' }).click();
  await expect(owner.getByRole('switch', { name: 'Switched on' })).toBeEnabled();

  await gym.addPerson('Zoe', 'New', { status: 'lead' });
  const yan = await gym.addMember('Yan', 'Yes', { marketingOptIn: true });
  await expectSent(yan.email, 'Thanks for your interest');
  const messages = owner.getByRole('table', { name: 'Messages' });
  await expect(async () => {
    await owner.reload();
    await expect(messages.getByRole('row').filter({ hasText: 'Has not agreed to marketing' })).toHaveCount(1, { timeout: 2000 });
    await expect(messages.getByRole('row').filter({ hasText: yan.email })).toContainText(/Sent|Delivered/, { timeout: 2000 });
  }).toPass({ timeout: 20_000 });
  for (const name of ['Zoe New', 'Yan Yes']) await expect(owner.getByRole('table', { name: 'People in this automation' }).getByRole('row').filter({ hasText: name })).toContainText('1 of 3');

  await owner.getByRole('link', { name: '← Automations' }).click();
  await expect(row(owner, 'New lead follow-up')).toContainText('2 in it now');
  await expect(row(owner, 'New lead follow-up')).toContainText('1 sent');
});

test('start empty with a parameter; a template in use cannot be deleted; delete the automation', async ({ owner, gym }) => {
  await gym.addTemplate({ name: 'Sunday text', channel: 'sms', category: 'marketing', body: 'We open on Sundays' });
  await owner.goto('/messages/automations');
  await owner.getByRole('link', { name: 'Start empty' }).click();
  await owner.getByLabel('Automation name').fill('Back soon');
  await owner.getByLabel('Starts when').selectOption('no_checkin');
  await owner.getByLabel('Days without a check-in').fill('21');
  await expect(owner.getByTestId('dry-run')).toContainText('0 people would enter if you switched this on now.');
  await owner.getByRole('group', { name: 'Message 1' }).getByLabel('Template').selectOption({ label: 'Sunday text (text)' });
  await owner.getByRole('button', { name: 'Create automation' }).click();
  await expect(owner.getByText('An active member has not checked in for 21 days')).toBeVisible();

  const opened = owner.context().waitForEvent('page');
  await owner.getByRole('link', { name: 'Edit template' }).click();
  const template = await opened;
  await template.getByRole('button', { name: 'Delete template' }).click();
  await dialog(template).getByRole('button', { name: 'Delete template' }).click();
  await expect(dialog(template)).toContainText('This template is used by “Back soon”');

  await owner.getByRole('button', { name: 'Delete automation' }).click();
  await dialog(owner).getByRole('button', { name: 'Delete automation' }).click();
  await expect(owner).toHaveURL('/messages/automations');
  await expect(owner.getByText('No automations yet')).toBeVisible();
});
