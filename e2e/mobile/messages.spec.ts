import { randomUUID } from 'node:crypto';
import { ok, type Gym } from '../support/gym.ts';
import { openPhone } from '../support/phone.ts';
import { expect, loseNextAnswer, test } from '../support/test.ts';

async function answer(gym: Gym, personId: string, body: string): Promise<void> {
  const { api } = gym.owner;
  const { id } = await ok(api.PUT('/v1/orgs/{orgId}/people/{personId}/conversation', { params: { path: { orgId: gym.id, personId } } }));
  const path = { orgId: gym.id, conversationId: id };
  const { latestId } = await ok(api.GET('/v1/orgs/{orgId}/conversations/{conversationId}', { params: { path } }));
  await ok(api.POST('/v1/orgs/{orgId}/conversations/{conversationId}/replies', { params: { path }, body: { requestId: randomUUID(), channel: 'app', body, seen: latestId } }));
}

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
