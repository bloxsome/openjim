import { Phone } from '../support/phone.ts';
import { apiPath, expect, test } from '../support/test.ts';

test('after a screen breaks the app starts again from the first one', async ({ open, gym, problems }) => {
  problems.allow(/TypeError/);
  const mia = await gym.addMember('Mia', 'Berg');
  const page = await open(mia);
  await page.route(apiPath('/my/orgs/*/reservations'), (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '{"not":"a list"}' }));
  await page.goto('/bookings');
  const phone = new Phone(page);
  await expect(phone.text('Something went wrong')).toBeVisible();
  await phone.button('Try again').click();
  await expect(phone.tab('Profile')).toBeVisible();
  await expect(page).toHaveURL(/\/schedule$/);
  await expect(phone.text('Something went wrong')).toBeHidden();

  await phone.tab('My bookings').click();
  await expect(phone.text('Something went wrong')).toBeVisible();
  await phone.button('Try again').click();
  await phone.tab('Profile').click();
  await expect(phone.text(mia.email)).toBeVisible();
});
