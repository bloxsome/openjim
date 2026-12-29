import { WEB } from '../support/env.ts';
import { HostedForm, UNSAFE_URLS } from '../support/hosted-form.ts';
import { expect, test } from '../support/test.ts';
import { alert, item } from '../support/web.ts';

test('a card saved on the provider’s page is picked up once on return; a canceled form saves nothing', async ({ open, gym }) => {
  await gym.addPack();
  const page = await open(await gym.addMember());
  const form = await HostedForm.on(page);
  await page.goto('/member/membership?from=email');
  await page.getByRole('button', { name: 'Add a payment method' }).click();
  await form.saveCard('4242');
  await form.goBack('done');
  expect(form.setups).toEqual([{ kind: 'card', returnUrl: `${WEB}/member/membership?from=email` }]);
  await expect(page.getByText('Payment method saved.')).toBeVisible();
  await expect(item(page, 'visa card ending 4242')).toBeVisible();
  await expect(page).toHaveURL('/member/membership?from=email');
  expect(form.syncs).toBe(1);

  await page.getByRole('button', { name: 'Add a payment method' }).click();
  await form.goBack('canceled');
  await expect(page.getByText('Adding a payment method was canceled. Nothing was saved.')).toBeVisible();
  await expect(page).toHaveURL('/member/membership?from=email');
  expect(form.syncs).toBe(1);

  await page.getByRole('button', { name: 'Add a payment method' }).click();
  await form.goBack('done');
  await expect(page.getByText('No new payment method was saved.')).toBeVisible();
});

test('only an https address from the provider is opened', async ({ open, gym }) => {
  await gym.addPack();
  const page = await open(await gym.addMember());
  const form = await HostedForm.on(page);
  for (const url of UNSAFE_URLS) {
    form.url = url;
    await page.goto('/member/membership');
    await page.getByRole('button', { name: 'Add a payment method' }).click();
    await expect(alert(page)).toContainText('will not open');
    await expect(page).toHaveURL('/member/membership');
  }
});
