import { newEmail, ok } from '../support/gym.ts';
import { expectSent, linkSentTo, outbox } from '../support/outbox.ts';
import { openPhone } from '../support/phone.ts';
import { apiPath, expect, test } from '../support/test.ts';

const PREFERENCES = '/my/orgs/*/message-preferences';
const NEWS = 'News and offers by email';
const TEXTS = 'Texts about my bookings and payments';

test('edit the phone number', async ({ open, gym }) => {
  const phone = await openPhone(open, await gym.addMember());
  await phone.tab('Profile').click();
  await phone.button('Edit profile').click();
  await phone.field('Phone').fill('+1 555 010 2030');
  await phone.button('Save').click();
  await expect(phone.text('Your profile was updated.')).toBeVisible();
  await expect(phone.text('+1 555 010 2030')).toBeVisible();
});

test('message preferences: two changes at once are both kept; a failed one goes back and says so', async ({ open, gym, problems }) => {
  const phone = await openPhone(open, await gym.addMember());
  await phone.tab('Profile').click();
  await expect(phone.switch(NEWS)).not.toBeChecked();
  const texts = await phone.switch(TEXTS).isChecked();
  let saved = 0;
  phone.page.on('response', (r) => void (r.request().method() === 'PATCH' && r.ok() && saved++));
  await phone.switch(NEWS).click();
  await phone.switch(TEXTS).click();
  await expect.poll(() => saved).toBe(2);
  await phone.page.reload();
  await phone.tab('Profile').click();
  await expect(phone.switch(NEWS)).toBeChecked();
  await expect(phone.switch(TEXTS)).toBeChecked({ checked: !texts });

  problems.allow(/^500 from PATCH/);
  await phone.page.route(apiPath(PREFERENCES), (route) => route.fulfill({ status: 500, json: { error: { code: 'internal_error', message: 'Something went wrong' } } }), { times: 1 });
  await phone.switch(NEWS).click();
  await expect(phone.text(`“${NEWS}” was not changed. Something went wrong`)).toBeVisible();
  await expect(phone.switch(NEWS)).toBeChecked();
  await phone.page.route(apiPath(PREFERENCES), (route) => route.abort(), { times: 1 });
  await phone.switch(NEWS).click();
  await expect(phone.text(/was not changed\. Could not reach the server/)).toBeVisible();
  await expect(phone.switch(NEWS)).toBeChecked();
  await phone.switch(NEWS).click();
  await expect(phone.text(/was not changed/)).toBeHidden();
  await expect(phone.switch(NEWS)).not.toBeChecked();
});

test('the notice to confirm the email goes once the link was opened on another device', async ({ open, gym }) => {
  const member = await gym.addMember();
  const phone = await openPhone(open, member);
  await phone.tab('Profile').click();
  await expect(phone.text(`Confirm your email: open the link we sent to ${member.email}.`)).toBeVisible();
  const first = await linkSentTo(member.email, 'verify-email');
  await phone.button('Send the link again').click();
  await expect(phone.text(`A new link is on its way to ${member.email}.`)).toBeVisible();
  const link = await linkSentTo(member.email, 'verify-email', first);
  await ok(member.api.POST('/v1/auth/verify-email', { body: { token: new URL(link).searchParams.get('token')! } }));
  await phone.tab('Schedule').click();
  await phone.tab('Profile').click();
  await expect(phone.button('Send the link again')).toBeHidden();
});

test('forgotten password: the same answer with and without an account', async ({ open, gym }) => {
  const member = await gym.addMember();
  const nobody = newEmail('nobody');
  const phone = await openPhone(open);
  await phone.field('Email').fill(member.email);
  await phone.button('Forgot password?').click();
  await expect(phone.field('Email')).toHaveValue(member.email);
  for (const email of [nobody, member.email]) {
    await phone.field('Email').fill(email);
    await phone.button('Send the link').click();
    await expect(phone.text(`If there is an account for ${email}, a link is on its way.`)).toBeVisible();
  }
  await expectSent(member.email, '/reset-password?token=');
  // Asked for first, so it would have been here by now.
  expect(await outbox(nobody)).toEqual([]);
  await phone.field('Email').fill('not-an-email');
  await phone.button('Send the link').click();
  await expect(phone.text(/Invalid email address/)).toBeVisible();
});

test('members and staff can get the source code of the app', async ({ open, gym }) => {
  const member = await openPhone(open, await gym.addMember());
  await member.tab('Profile').click();
  const staff = await openPhone(open, await gym.addStaff('Front desk'));
  await staff.tab('Account').click();
  for (const phone of [member, staff]) {
    const opened = phone.page.waitForEvent('popup');
    await phone.button('Source code').click();
    await expect(await opened).toHaveURL(/\/health$/);
  }
});
