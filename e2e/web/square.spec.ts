import { API } from '../support/env.ts';
import { blockSquareFieldsOnce, CARDS, serveSquareFields, SQUARE, squareCalls } from '../support/square.ts';
import { chooseOption, expect, expectNoSidewaysScroll, test } from '../support/test.ts';
import { alert, item } from '../support/web.ts';

test('a gym connects Square: the webhook address comes first, mistakes are explained, keys are not shown again', async ({ owner, gym }) => {
  await owner.goto('/settings');
  await owner.getByLabel('Charge cards through').selectOption('square');
  const keys = owner.locator('fieldset').filter({ hasText: 'Square keys' });
  await expect(keys).toContainText('First register this address at Square');
  await expect(keys.getByTestId('webhook-url')).toHaveText(`${API}/v1/webhooks/payments/square/${gym.id}`);

  await expect(keys.getByLabel('Application ID')).toHaveAttribute('type', 'text');
  await expect(keys.getByLabel('Access token')).toHaveAttribute('type', 'password');
  await keys.getByLabel('Application ID').fill(SQUARE.applicationId);
  await keys.getByLabel('Access token').fill(SQUARE.accessToken);
  await keys.getByLabel('Location ID').fill('LWRONG');
  await keys.getByLabel('Webhook signature key').fill(SQUARE.webhookSignatureKey);
  await owner.getByRole('button', { name: 'Save provider and keys' }).click();
  await expect(alert(owner)).toContainText('This Square account has no location with that ID. It has: Main (LMAIN).');

  await keys.getByLabel('Location ID').fill(SQUARE.locationId);
  await owner.getByRole('button', { name: 'Save provider and keys' }).click();
  await expect(owner.getByText('Payment provider saved.')).toBeVisible();
  await expect(owner.getByText('Square: accepts card in USD')).toBeVisible();
  await expect(owner.getByText('These are test keys: Square moves no real money.')).toBeVisible();
  await expect(keys).toContainText('Must be registered at Square');
  await expect(owner.getByText(SQUARE.accessToken)).toHaveCount(0);
  await owner.setViewportSize({ width: 390, height: 844 });
  await expectNoSidewaysScroll(owner);
});

test('a member saves a card in Square’s fields and pays with it', async ({ open, gym }) => {
  await gym.connectSquare();
  await gym.addPack('2-class pack', 2);
  const mia = await gym.addMember('Mia', 'Member');
  const page = await open(mia);
  await page.setViewportSize({ width: 390, height: 844 });
  await serveSquareFields(page);
  await blockSquareFieldsOnce(page);
  await page.goto('/member');
  await page.getByRole('button', { name: 'Add a payment method' }).click();
  const form = page.getByRole('group', { name: 'Add card' });
  await expect(form).toContainText('Square’s card form did not open');
  await form.getByRole('button', { name: 'Try again' }).click();
  await expect(form).toContainText('Test mode.');

  await form.getByRole('button', { name: 'Save card' }).click();
  await expect(form).toContainText('Card number is not valid');
  await form.getByLabel('Card number').fill(CARDS.refused);
  await form.getByRole('button', { name: 'Save card' }).click();
  await expect(form).toContainText('The card was not accepted. Check the details, or use another card.');
  await expectNoSidewaysScroll(page);
  await form.getByLabel('Card number').fill(CARDS.good);
  await form.getByRole('button', { name: 'Save card' }).click();
  await expect(page.getByText('Saved “Visa card ending 1111”.')).toBeVisible();
  await expect(item(page, 'Visa card ending 1111')).toBeVisible();
  await expect(form).toBeHidden();
  expect((await squareCalls(page)).at(-1)).toEqual({
    applicationId: SQUARE.applicationId,
    locationId: SQUARE.locationId,
    details: { intent: 'STORE', customerInitiated: true, sellerKeyedIn: false, billingContact: { givenName: 'Mia', familyName: 'Member', email: mia.email } },
  });

  await page.getByRole('button', { name: /^(Buy|Pay)/ }).click();
  await expect(page.getByRole('list', { name: 'My invoices' })).toContainText('Paid');
});

test('staff save a card for a person and sell with it', async ({ owner, gym }) => {
  await gym.connectSquare();
  await gym.addPack('2-class pack', 2);
  const { id } = await gym.addPerson('Alex', 'Member');
  await serveSquareFields(owner);
  await owner.goto(`/people/${id}?tab=memberships`);
  await owner.getByRole('button', { name: 'Add card' }).click();
  const form = owner.getByRole('group', { name: 'Add card' });
  await form.getByRole('button', { name: 'Cancel' }).click();
  await expect(form).toBeHidden();
  await owner.getByRole('button', { name: 'Add card' }).click();
  await form.getByLabel('Card number').fill(CARDS.good);
  await form.getByRole('button', { name: 'Save card' }).click();
  await expect(item(owner, 'Visa card ending 1111')).toBeVisible();
  expect(await squareCalls(owner)).toMatchObject([{ details: { customerInitiated: false, sellerKeyedIn: true, billingContact: { givenName: 'Alex' } } }]);

  await owner.getByRole('button', { name: 'Sell a plan' }).click();
  const dialog = owner.getByRole('dialog');
  await chooseOption(dialog.getByRole('combobox').last(), 'Visa card ending 1111');
  await dialog.getByRole('button', { name: /^(Sell|Charge)/ }).click();
  await expect(dialog).toBeHidden();
  await owner.getByRole('tab', { name: 'Invoices' }).click();
  await expect(owner.getByText('Paid', { exact: true })).toBeVisible();
});
