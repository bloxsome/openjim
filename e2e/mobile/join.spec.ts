import { newEmail, PASSWORD } from '../support/gym.ts';
import { openPhone } from '../support/phone.ts';
import { apiPath, expect, test } from '../support/test.ts';
import { inMinutes } from '../support/time.ts';

test('join from a pasted link, sign the waiver, and land on the schedule', async ({ open, gym }) => {
  await gym.addWaiver();
  const { id: locationId } = await gym.addLocation();
  await gym.addClass(locationId, 'Lunch HIIT', inMinutes(10), 1);
  const phone = await openPhone(open);
  await expect(phone.text('Sign in to book classes')).toBeVisible();
  await phone.button('Join a gym').click();
  await phone.field('Gym code or join link').fill(`https://gym.example/join/${gym.slug}?utm=flyer`);
  await phone.button('Find gym').click();
  await expect(phone.text(gym.name)).toBeVisible();

  // A yes to one gym's news is not carried over to another.
  const news = phone.switch(`Send me news and offers from ${gym.name} by email and text`);
  await expect(news).not.toBeChecked();
  await news.click();
  await expect(news).toBeChecked();
  await phone.button('Not your gym? Change').click();
  await phone.button('Find gym').click();
  await expect(news).not.toBeChecked();

  await phone.field('First name').fill('Alice');
  await phone.field('Last name').fill('Member');
  await phone.field('Email').fill(newEmail('alice'));
  await phone.field('Password').fill(PASSWORD);
  await phone.button(`Join ${gym.name}`).click();
  await expect(phone.text('Sign your waiver')).toBeVisible();
  await expect(phone.tab('Schedule')).toBeHidden();
  await phone.field('Type your full name to sign').fill('Alice Member');
  await phone.button('Sign Liability Waiver').click();
  await expect(phone.text('Lunch HIIT')).toBeVisible();
  await expect(phone.text('1 spot left')).toBeVisible();

  await phone.tab('Profile').click();
  await expect(phone.switch('News and offers by email')).not.toBeChecked();
  await phone.button(/^Liability Waiver, signed/).click();
  await expect(phone.text('You have signed version 1 of this document.')).toBeVisible();
});

test('a session that ends while the app is open leads to the sign-in screen, and leaves nothing behind', async ({ open, gym }) => {
  const member = await gym.addMember();
  const phone = await openPhone(open, member);
  await phone.tab('Check in').click();
  await expect(phone.text(/New code in/)).toBeVisible();
  await member.api.POST('/v1/auth/logout');
  await phone.tab('My bookings').click();
  await expect(phone.text('Sign in to book classes')).toBeVisible();
  expect(await phone.page.evaluate(() => Object.keys(localStorage).filter((key) => /session|me$|checkin/.test(key)))).toEqual([]);
});

test('a late refusal of the last session does not sign out whoever has signed in since', async ({ open, gym }) => {
  const [mia, ben] = [await gym.addMember('Mia', 'Berg'), await gym.addMember('Ben', 'Barbell')];
  const phone = await openPhone(open, mia);
  await expect(phone.tab('Profile')).toBeVisible();
  let answer = () => {};
  const released = new Promise<void>((resolve) => (answer = resolve));
  const path = apiPath('/my/orgs/*/reservations');
  await phone.page.route(
    path,
    async (route) => {
      await released;
      await route.fulfill({ response: await route.fetch() });
    },
    { times: 1 },
  );
  const asked = phone.page.waitForRequest(path);
  await phone.tab('My bookings').click();
  const late = await asked;
  await phone.tab('Profile').click();
  await phone.button('Sign out').click();
  await phone.field('Email').fill(ben.email);
  await phone.field('Password').fill(PASSWORD);
  await phone.button('Sign in').click();
  await expect(phone.tab('Profile')).toBeVisible();
  answer();
  expect((await late.response())?.status()).toBe(401);
  await phone.tab('Profile').click();
  await expect(phone.text(ben.email)).toBeVisible();
});

test('sign out, a wrong password, and sign in again', async ({ open, gym }) => {
  const member = await gym.addMember();
  const phone = await openPhone(open);
  await phone.field('Email').fill(member.email);
  await phone.field('Password').fill('wrong-password-1');
  await phone.button('Sign in').click();
  await expect(phone.text('Incorrect email or password')).toBeVisible();
  await phone.field('Password').fill(PASSWORD);
  await phone.button('Sign in').click();
  await expect(phone.tab('Schedule')).toBeVisible();
  await phone.page.reload();
  await phone.tab('Profile').click();
  await phone.button('Sign out').click();
  await expect(phone.text('Sign in to book classes')).toBeVisible();
  // Whoever signs in next is not taken to the last one's screen.
  await expect(phone.page).toHaveURL(/\/sign-in$/);
  await phone.page.reload();
  await expect(phone.text('Sign in to book classes')).toBeVisible();
});
