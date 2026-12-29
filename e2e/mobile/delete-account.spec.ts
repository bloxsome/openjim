import { ok, PASSWORD, unique, type Gym } from '../support/gym.ts';
import { Handset } from '../support/handset.ts';
import { openPhone, Phone } from '../support/phone.ts';
import { apiPath, expect, test } from '../support/test.ts';

const kept = (phone: Phone) => phone.page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('openjim.')));

async function memberWithPlan(gym: Gym) {
  await gym.takePayments();
  const mia = await gym.addMember('Mia', 'Member');
  await gym.addCard(mia.personId);
  await gym.sell(mia.personId, (await gym.addMonthlyPlan()).id);
  return mia;
}

test('a member deletes their account, and the phone forgets them', async ({ open, gym, problems }) => {
  const mia = await memberWithPlan(gym);
  await gym.addLocation();
  const phone = await openPhone(open, mia);
  await phone.tab('Check in').click();
  await expect(phone.page.getByRole('img', { name: 'Your check-in code' })).toBeVisible();
  await phone.tab('Profile').click();
  await phone.button('Delete my account').click();
  await expect(phone.text('Your membership ends: Monthly Unlimited')).toBeVisible();
  await expect(phone.text('1 saved payment method: removed')).toBeVisible();
  await expect(phone.text('1 invoice with the payments, without your name')).toBeVisible();
  for (const fact of [/is not given back/, /exactly as you signed them, with your name/, /cannot be undone/]) await expect(phone.text(fact)).toBeVisible();

  await phone.field('Password').fill('not my password');
  await phone.topButton('Delete my account').click();
  await expect(phone.text('This is not your password')).toBeVisible();

  // The payment provider does not answer: the account is still there, and the same button goes on.
  problems.allow(/^502 from POST/);
  const message = 'The payment provider did not answer';
  await phone.page.route(apiPath('/me/deletion'), (route) => (route.request().method() === 'POST' ? route.fulfill({ status: 502, json: { error: { code: 'payment_provider_unavailable', message } } }) : route.continue()));
  await phone.field('Password').fill(PASSWORD);
  await phone.topButton('Delete my account').click();
  await expect(phone.text(message)).toBeVisible();
  await phone.page.unroute(apiPath('/me/deletion'));

  await phone.topButton('Delete my account').click();
  await expect(phone.text('Your account is deleted')).toBeVisible();
  await expect(phone.text(`You are signed out everywhere. One last email to ${mia.email} confirms it.`)).toBeVisible();
  expect(await kept(phone)).toEqual([]);
  await phone.button('Go to sign in').click();
  await phone.signIn(mia.email);
  await expect(phone.page.getByRole('alert').filter({ visible: true })).toBeVisible();
});

test('deleting an account ends the notifications on the phone, and leaves nothing about them there', async ({ open, gym }) => {
  await gym.addLocation();
  const mia = await gym.addMember('Mia', 'Member');
  const page = await open(mia);
  const handset = await Handset.in(page, unique('mia'));
  const phone = new Phone(page);
  await page.goto('/profile');
  await phone.switch('Notifications on this phone').click();
  await expect.poll(async () => (await ok(mia.api.GET('/v1/me/device'))).registered).toBe(true);
  const link = { for: mia.userId, org: gym.id, as: 'member', to: 'bookings' };
  expect(await handset.shows(link)).toBe(true);
  expect(await kept(phone)).toContain(`openjim.notifications.${mia.userId}`);

  await phone.button('Delete my account').click();
  await phone.field('Password').fill(PASSWORD);
  await phone.topButton('Delete my account').click();
  await expect(phone.text('Your account is deleted')).toBeVisible();
  await expect.poll(handset.silenced).toBe(1);
  expect(await handset.shows(link)).toBe(false);
  expect(await kept(phone)).toEqual([]);
});

test('a guardian is told what to do first', async ({ open, gym }) => {
  const mia = await gym.addMember('Mia', 'Member');
  await gym.addFamily(mia.personId);
  const phone = await openPhone(open, mia);
  await phone.tab('Profile').click();
  await phone.button('Delete my account').click();
  await expect(phone.text('To do first')).toBeVisible();
  await expect(phone.text(/You are the only guardian of Kim Lee/)).toBeVisible();
  await expect(phone.button('Check again')).toBeVisible();
  await expect(phone.field('Password')).toBeHidden();
});

test('someone who only works at a gym deletes their account, and so does someone who will not sign the waiver', async ({ open, gym }) => {
  await gym.addLocation();
  const staff = await openPhone(open, await gym.addStaff('Front desk'));
  await staff.tab('Account').click();
  await staff.button('Delete my account').click();
  await expect(staff.text('You lose your access as staff')).toBeVisible();
  await gym.addWaiver();
  const member = await openPhone(open, await gym.addMember());
  await expect(member.text('Sign your waiver')).toBeVisible();
  await member.button('Delete my account').click();
  await expect(member.text('Your profile, messages and workout results are erased')).toBeVisible();
  for (const phone of [staff, member]) {
    await phone.field('Password').fill(PASSWORD);
    await phone.topButton('Delete my account').click();
    await expect(phone.text('Your account is deleted')).toBeVisible();
    expect(await kept(phone)).toEqual([]);
  }
});
