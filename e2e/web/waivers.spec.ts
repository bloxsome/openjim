import { expect, test } from '../support/test.ts';
import { alert, dialog, item, row } from '../support/web.ts';

test('create a waiver and switch it between required, optional and inactive', async ({ owner }) => {
  await owner.goto('/waivers');
  await expect(owner.getByText('No waivers yet')).toBeVisible();
  await owner.getByRole('button', { name: 'New waiver' }).first().click();
  await dialog(owner).getByLabel('Name').fill('House Rules');
  await dialog(owner).getByLabel('Text').fill('Wipe down the equipment.');
  await dialog(owner).getByRole('button', { name: 'Create waiver' }).click();
  const waiver = row(owner, 'House Rules');
  await expect(waiver).toContainText('Required');
  await expect(waiver).toContainText('v1');
  await waiver.getByRole('button', { name: 'Make optional' }).click();
  await expect(waiver).toContainText('Optional');
  await waiver.getByRole('button', { name: 'Deactivate' }).click();
  await dialog(owner).getByRole('button', { name: 'Deactivate' }).click();
  await expect(waiver).toContainText('Inactive');
  await waiver.getByRole('button', { name: 'Activate' }).click();
  await expect(waiver.getByText('Active', { exact: true })).toBeVisible();
});

test('changing the text publishes a new version, which must be confirmed', async ({ owner, gym }) => {
  await gym.addWaiver();
  await owner.goto('/waivers');
  await owner.getByRole('link', { name: 'Liability Waiver' }).click();
  await expect(owner.getByText('Nobody has signed yet')).toBeVisible();
  await owner.getByLabel('Text').fill('I take part at my own risk. I put the weights back.');
  await owner.getByRole('button', { name: 'Publish version 2' }).click();
  await expect(alert(owner)).toContainText('Tick the box to confirm');
  await owner.getByLabel('Publish a new version that everyone must sign again').check();
  await owner.getByRole('button', { name: 'Publish version 2' }).click();
  await expect(owner.getByText('Saved.')).toBeVisible();
  await expect(owner.getByText('Version 2').first()).toBeVisible();
});

test('staff record a signature made on paper', async ({ owner, gym }) => {
  await gym.addWaiver();
  const { id } = await gym.addPerson('Alex', 'Member');
  await owner.goto(`/people/${id}?tab=waivers`);
  await expect(owner.getByText('Not signed', { exact: true })).toBeVisible();
  await owner.getByRole('button', { name: 'Record signature' }).click();
  await expect(dialog(owner)).toContainText('I take part at my own risk.');
  await dialog(owner).getByLabel(/^I saw Alex read and sign/).check();
  await dialog(owner).getByRole('button', { name: 'Record signature' }).click();
  await expect(item(owner, 'Liability Waiver').getByText('Signed', { exact: true })).toBeVisible();
  await owner.goto('/waivers');
  await owner.getByRole('link', { name: 'Liability Waiver' }).click();
  await expect(row(owner, 'Alex Member')).toContainText('Current');
});
