import { ok } from '../support/gym.ts';
import { openPhone } from '../support/phone.ts';
import { answer } from '../support/staff.ts';
import { expect, loseNextAnswer, test } from '../support/test.ts';

test('write to the gym, once even when the answer is lost, and read what staff say', async ({ open, gym }) => {
  const alice = await gym.addMember('Alice', 'Member');
  const phone = await openPhone(open, alice);
  await phone.tab('Profile').click();
  await expect(phone.button('Edit profile')).toBeVisible();
  await expect(phone.button('Write to the gym')).toBeHidden();
  await gym.setMessaging({ memberMessages: true });
  await phone.page.reload();
  await phone.tab('Profile').click();
  await phone.button('Write to the gym').click();
  await phone.field('Message').fill('Can I bring a friend?');
  await loseNextAnswer(phone.page, '/my/orgs/*/conversation/messages');
  await phone.button('Send').click();
  await expect(phone.text(/Could not reach the server/)).toBeVisible();
  await phone.button('Send').click();
  await expect(phone.field('Message')).toHaveValue('');
  await expect(phone.page.getByText('Can I bring a friend?', { exact: true }).filter({ visible: true })).toHaveCount(1);

  await answer(gym, alice.personId, 'Of course');
  await expect(phone.text('Of course')).toBeVisible({ timeout: 20_000 });
});

test('a message corrected after a lost answer is not sent beside the first unless they say so', async ({ open, gym }) => {
  await gym.setMessaging({ memberMessages: true });
  const phone = await openPhone(open, await gym.addMember('Alice', 'Member'), '/messages');
  await phone.field('Message').fill('See you at five');
  await loseNextAnswer(phone.page, '/my/orgs/*/conversation/messages');
  await phone.button('Send').click();
  await expect(phone.text(/Could not reach the server/)).toBeVisible();
  await phone.field('Message').fill('See you at six');
  for (const _ of ['once', 'and again']) {
    await phone.button('Send', { exact: true }).click();
    await expect(phone.text(/We already received this/)).toBeVisible();
    await expect(phone.page.getByText('See you at five', { exact: true }).filter({ visible: true })).toHaveCount(1);
    await expect(phone.page.getByText('See you at six', { exact: true }).and(phone.page.locator(':not(textarea)'))).toHaveCount(0);
  }
  await phone.button('Send as another message').click();
  await expect(phone.field('Message')).toHaveValue('');
  await expect(phone.text('See you at six')).toBeVisible();
  await expect(phone.text(/We already received this/)).toBeHidden();
});

test('a guardian writes about their child, apart from what they write about themselves', async ({ open, gym }) => {
  await gym.setMessaging({ memberMessages: true });
  const pat = await gym.addMember('Pat', 'Lee');
  const { childId } = await gym.addFamily(pat.personId);
  const phone = await openPhone(open, pat, '/messages');
  await expect(phone.text('No messages yet')).toBeVisible();
  await phone.page.goto('/person');
  await phone.radio(/^Kim/).click();
  await phone.tab('Profile').click();
  await expect(phone.text('Messages about Kim')).toBeVisible();
  await phone.button('Write to the gym').click();
  await expect(phone.text('About Kim')).toBeVisible();
  await phone.field('Message').fill('Kim is ill');
  await phone.button('Send').click();
  await expect(phone.field('Message')).toHaveValue('');
  await expect(phone.text('Kim is ill')).toBeVisible();

  const about = (header?: { 'x-person-id': string }) => ok(pat.api.GET('/v1/my/orgs/{orgId}/conversation', { params: { path: { orgId: gym.id }, ...(header ? { header } : {}) } }));
  expect((await about({ 'x-person-id': childId })).messages.map((m) => m.body)).toEqual(['Kim is ill']);
  expect((await about()).messages).toEqual([]);
});

test('an answer waits on the profile until it is read', async ({ open, gym }) => {
  await gym.setMessaging({ memberMessages: true });
  const alice = await gym.addMember('Alice', 'Member');
  await answer(gym, alice.personId, 'You left your shoes here');
  const phone = await openPhone(open, alice);
  await phone.tab('Profile').click();
  await expect(phone.text('New answer')).toBeVisible();
  await phone.button('Read the answer').click();
  await expect(phone.text('You left your shoes here')).toBeVisible();
  await phone.page.goBack();
  await expect(phone.button('Write to the gym')).toBeVisible();
  await expect(phone.text('New answer')).toBeHidden();
});
