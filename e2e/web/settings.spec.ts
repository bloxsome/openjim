import { expect, test } from '../support/test.ts';
import { alert, dialog, item } from '../support/web.ts';

test('rename the gym; add and edit locations; an unknown time zone is refused', async ({ owner, gym }) => {
  await owner.goto('/settings');
  await owner.getByLabel('Gym name').fill(`${gym.name} Renamed`);
  await owner.getByRole('button', { name: 'Save name' }).click();
  await expect(owner.getByText('Name saved.')).toBeVisible();
  await expect(owner.getByRole('complementary').first()).toContainText(`${gym.name} Renamed`);

  await owner.getByLabel('Location name').fill('Uptown');
  await owner.getByLabel('Time zone').fill('Mars/Olympus');
  await owner.getByRole('button', { name: 'Add location' }).click();
  await expect(alert(owner)).toContainText('is not a time zone this browser knows');
  await owner.getByLabel('Time zone').fill('Asia/Tokyo');
  await owner.getByRole('button', { name: 'Add location' }).click();
  await expect(item(owner, 'Uptown')).toContainText('Asia/Tokyo');

  await item(owner, 'Uptown').getByRole('button', { name: 'Edit' }).click();
  await dialog(owner).getByLabel('Location name').fill('Uptown Loft');
  await dialog(owner).getByRole('button', { name: 'Save location' }).click();
  await expect(item(owner, 'Uptown Loft')).toContainText('Asia/Tokyo');
});

test('the brand color of the gym is on its pages from the first answer, and can go back to the default', async ({ owner, gym, open }) => {
  const TEAL = 'rgb(15, 118, 110)';
  const DEFAULT = 'rgb(37, 99, 235)';
  const save = owner.getByRole('button', { name: 'Save color' });
  // Not the button that is pressed, which has a lighter shade while the pointer is on it.
  const sample = owner.getByRole('button', { name: 'Save name' });
  await owner.goto('/settings');
  await expect(sample).toHaveCSS('background-color', DEFAULT);

  await owner.getByLabel('Brand color', { exact: true }).fill('teal');
  await save.click();
  await expect(alert(owner)).toContainText('three or six digits');
  await owner.getByLabel('Brand color', { exact: true }).fill('#0F766E');
  // The preview shows it before the console has it.
  await expect(owner.getByTestId('brand-preview-light').getByText('Button')).toHaveCSS('background-color', TEAL);
  await expect(sample).toHaveCSS('background-color', DEFAULT);
  await save.click();
  await expect(owner.getByText('Color saved.')).toBeVisible();
  await expect(sample).toHaveCSS('background-color', TEAL);
  await owner.reload();
  await expect(sample).toHaveCSS('background-color', TEAL);

  const visitor = await open();
  for (const path of [`/join/${gym.slug}`, `/join/${gym.slug}/enquire`, `/book/${gym.slug}`]) {
    expect(await (await visitor.request.get(path)).text(), path).toContain('--oj-brand: #0f766e');
  }
  await visitor.goto(`/join/${gym.slug}`);
  await expect(visitor.getByRole('button', { name: /join|create/i }).first()).toHaveCSS('background-color', TEAL);
  const member = await open(await gym.addMember());
  await member.goto('/member');
  await expect(member.locator('main')).toBeVisible();
  await expect.poll(() => member.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--oj-brand').trim())).toBe('#0f766e');

  await owner.getByLabel('Brand color', { exact: true }).fill('');
  await save.click();
  await expect(sample).toHaveCSS('background-color', DEFAULT);
  expect(await (await visitor.request.get(`/join/${gym.slug}`)).text()).not.toContain('#0f766e');
});

test('create, edit and delete a role', async ({ owner }) => {
  await owner.goto('/settings');
  await owner.getByRole('button', { name: 'New role' }).click();
  await dialog(owner).getByLabel('Role name').fill('Scheduler');
  await dialog(owner).getByLabel(/Create and edit classes and the schedule/).check();
  await dialog(owner).getByRole('button', { name: 'Create role' }).click();
  await expect(item(owner, 'Scheduler')).toContainText('Create and edit classes and the schedule');

  await item(owner, 'Scheduler').getByRole('button', { name: 'Edit' }).click();
  await dialog(owner).getByLabel('Role name').fill('Scheduler Plus');
  await dialog(owner).getByLabel(/See member and lead profiles/).check();
  await dialog(owner).getByRole('button', { name: 'Save role' }).click();
  await expect(item(owner, 'Scheduler Plus')).toContainText('See member and lead profiles');

  await item(owner, 'Scheduler Plus').getByRole('button', { name: 'Delete' }).click();
  await dialog(owner).getByRole('button', { name: 'Delete role' }).click();
  await expect(item(owner, 'Scheduler Plus')).toHaveCount(0);
});

test('payment provider: Stripe asks for its keys without showing them, the test provider needs none', async ({ owner }) => {
  await owner.goto('/settings');
  const provider = owner.getByLabel('Charge cards through');
  await provider.selectOption('stripe');
  const keys = owner.locator('fieldset').filter({ hasText: 'Stripe keys' });
  await expect(keys).toContainText('stored encrypted and can never be shown again');
  const inputs = await keys.locator('input').all();
  expect(inputs.length).toBeGreaterThan(0);
  for (const input of inputs) {
    await expect(input).toHaveAttribute('type', 'password');
    await expect(input).toHaveAttribute('autocomplete', 'off');
  }
  await provider.selectOption('fake');
  await owner.getByRole('button', { name: 'Save provider' }).click();
  await expect(owner.getByText('Payment provider saved.')).toBeVisible();
  await expect(owner.getByText('The fake provider is for development only')).toBeVisible();
  await provider.selectOption('');
  await owner.getByRole('button', { name: 'Save provider' }).click();
  await expect(owner.getByText('The fake provider is for development only')).toBeHidden();
});

test('messaging: sender details unlock marketing; a provider of the gym’s own and back', async ({ owner }) => {
  await owner.goto('/settings');
  const email = owner.getByRole('region', { name: 'Email', exact: true });
  await expect(email).toContainText('Marketing email needs the gym’s postal address in the messaging settings.');

  await owner.getByLabel('Send email through').selectOption('resend');
  await expect(email).toContainText('First register this address');
  await expect(email.getByTestId('webhook-url-email')).toContainText('/webhooks/');
  await email.getByLabel('API key', { exact: true }).fill('re_made_up');
  await email.getByLabel('Webhook signing secret').fill('whsec_made_up');
  await email.getByRole('button', { name: 'Save email provider and keys' }).click();
  await expect(email.getByRole('alert')).toContainText('Set the "from" address first');

  await owner.getByLabel('From address').fill('hello@gym.example');
  await owner.getByLabel('Postal address').fill('1 Main Street\nSpringfield');
  await owner.getByRole('button', { name: 'Save sender details' }).click();
  await expect(owner.getByText('Sender details saved.')).toBeVisible();
  await expect(email).toContainText('Marketing ready');

  const texts = owner.getByRole('region', { name: 'Texts', exact: true });
  await owner.getByLabel('Send texts through').selectOption('fake-sms');
  await texts.getByRole('button', { name: 'Save text provider' }).click();
  await expect(texts).toContainText('for development only');
  await owner.getByLabel('Send texts through').selectOption('');
  await texts.getByRole('button', { name: 'Save text provider' }).click();
  await expect(texts).not.toContainText('for development only');
});

test('messaging: an admin sees why only an owner can change the email account', async ({ open, gym }) => {
  const admin = await open(await gym.addStaff('Admin'));
  await admin.goto('/settings');
  await expect(admin.getByRole('region', { name: 'Email', exact: true })).toContainText('Only an owner can change the email account');
  await expect(admin.getByLabel('Send email through')).toHaveCount(0);
  await expect(admin.getByLabel('Send texts through')).toBeVisible();
});
