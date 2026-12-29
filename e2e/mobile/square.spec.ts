import { WEB } from '../support/env.ts';
import { openPhone } from '../support/phone.ts';
import { CARDS, serveSquareFields } from '../support/square.ts';
import { expect, test } from '../support/test.ts';

test('with Square, the app sends the member to the web app for the card and finds it when they come back', async ({ open, gym }) => {
  await gym.connectSquare();
  const phone = await openPhone(open, await gym.addMember(), '/membership');
  await serveSquareFields(phone.page);
  await phone.button('Add payment method').click();
  await expect(phone.text(/come back to this app yourself/)).toBeVisible();
  await phone.button('Add card').click();

  await phone.page.waitForURL(`${WEB}/member/membership?gym=${gym.id}`);
  await phone.page.getByRole('button', { name: 'Add a payment method' }).click();
  await phone.page.getByLabel('Card number').fill(CARDS.good);
  await phone.page.getByRole('button', { name: 'Save card' }).click();
  await expect(phone.page.getByText('Saved “Visa card ending 1111”.')).toBeVisible();

  await phone.page.goBack();
  await expect(phone.text('Visa ending 1111 is ready to use.')).toBeVisible();
});
