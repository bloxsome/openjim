import { newPhone } from '../support/gym.ts';
import { expectSent } from '../support/outbox.ts';
import { chooseOption, expect, expectNoSidewaysScroll, test } from '../support/test.ts';
import { card, dialog, nav } from '../support/web.ts';

const thread = 'Messages';

test('a text arrives without a reload, is answered, closed, and comes back when they write again', async ({ owner, gym }) => {
  await gym.allowMarketing();
  const phone = newPhone();
  await gym.addPerson('Ann', 'Member', { phone });
  await owner.goto('/inbox');
  await expect(owner.getByText('Nothing to answer')).toBeVisible();
  await gym.receiveText(phone, 'Is the 6 pm class on?');
  const inList = owner.getByRole('list', { name: 'Conversations' }).getByRole('link', { name: /Ann Member/ });
  await expect(inList).toContainText('Is the 6 pm class on?', { timeout: 20_000 });
  await inList.click();
  await expect(owner.getByRole('log', { name: thread })).toContainText('Is the 6 pm class on?');
  await expect(inList).not.toContainText('Unread');

  await expect(owner.getByRole('radio', { name: /^Text/ })).toBeChecked();
  await expect(owner.getByRole('radio', { name: /In the app.*switched off/ })).toBeDisabled();
  await owner.getByLabel('Message', { exact: true }).fill('Yes, see you there');
  await owner.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(owner.getByRole('log', { name: thread })).toContainText('Yes, see you there');
  await expect(owner.getByLabel('Message', { exact: true })).toHaveValue('');
  await expectSent(phone, 'Yes, see you there');

  await owner.getByRole('button', { name: 'Mark as done' }).click();
  await expect(owner.getByText('Nothing to answer')).toBeVisible();
  await gym.receiveText(phone, 'Great, thanks');
  await expect(inList).toContainText('Great, thanks', { timeout: 20_000 });
});

test('someone unknown becomes a lead, or is linked to a person and moved out again', async ({ owner, gym }) => {
  const [first, second] = [newPhone(), newPhone()];
  await gym.addPerson('Ben', 'Member');
  await gym.receiveText(first, 'Do you have kids classes?');
  await gym.receiveText(second, 'This is my new number');
  await owner.goto('/inbox');
  await owner.getByRole('link', { name: new RegExp(`\\${first}`) }).click();
  await owner.getByRole('button', { name: 'Add as a lead' }).click();
  await dialog(owner).getByLabel('First name').fill('Lou');
  await dialog(owner).getByLabel('Last name').fill('New');
  await dialog(owner).getByRole('button', { name: 'Add lead' }).click();
  await owner.getByRole('heading', { name: 'Lou New' }).getByRole('link').click();
  await owner.getByRole('tab', { name: 'Activity' }).click();
  await expect(owner.getByRole('list', { name: 'Timeline' })).toContainText('Do you have kids classes?');

  await nav(owner, 'Inbox').or(owner.getByRole('link', { name: /^Inbox/ })).first().click();
  await owner.getByRole('link', { name: new RegExp(`\\${second}`) }).click();
  await owner.getByRole('button', { name: 'Link to a person' }).click();
  await dialog(owner).getByLabel('Find a person').fill('Ben');
  await dialog(owner).getByRole('radio', { name: /Ben Member/ }).check();
  await dialog(owner).getByRole('button', { name: 'Link', exact: true }).click();
  await expect(owner.getByRole('heading', { name: 'Ben Member' })).toBeVisible();
  await expect(owner.getByRole('log', { name: thread })).toContainText('This is my new number');
  await owner.getByRole('button', { name: 'Not their number' }).click();
  await dialog(owner).getByRole('button', { name: 'Move them out' }).click();
  await expect(owner.getByRole('heading', { name: second })).toBeVisible();
});

test('a colleague’s answer shows before a second one goes out, and a conversation is handed over', async ({ owner, open, gym }) => {
  await gym.allowMarketing();
  const phone = newPhone();
  await gym.addPerson('Ann', 'Member', { phone });
  await gym.receiveText(phone, 'Is there parking?');
  const desk = await open(await gym.addStaff('Front desk', 'Dee Desk'));
  for (const page of [owner, desk]) {
    await page.goto('/inbox');
    await page.getByRole('link', { name: /Ann Member/ }).click();
    await expect(page.getByRole('log', { name: thread })).toContainText('Is there parking?');
  }
  // Only what each has on the screen counts, so hold back the refresh of one.
  await desk.route(/\/conversations\/[^/]+$/, (route) => (route.request().method() === 'GET' ? new Promise((done) => setTimeout(() => done(route.continue()), 8000)) : route.continue()));
  await owner.getByLabel('Message', { exact: true }).fill('Yes, behind the building');
  await owner.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(owner.getByRole('log', { name: thread })).toContainText('Yes, behind the building');
  await desk.getByLabel('Message', { exact: true }).fill('No, sorry');
  await desk.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(desk.getByText('A colleague has answered since you opened this')).toBeVisible();
  await expect(desk.getByRole('log', { name: thread })).toContainText('Yes, behind the building', { timeout: 25_000 });
  await expect(desk.getByLabel('Message', { exact: true })).toHaveValue('No, sorry');
  desk.on('dialog', (d) => void d.accept());

  const saved = owner.waitForResponse((r) => r.request().method() === 'PATCH' && r.ok());
  await chooseOption(owner.getByRole('region', { name: /Ann Member/ }).getByLabel('Assigned to'), 'Dee Desk');
  await saved;
  await desk.goto('/inbox');
  await desk.getByLabel('Assigned to').selectOption('me');
  await expect(desk.getByRole('list', { name: 'Conversations' })).toContainText('Ann Member');
});

test('at night a text waits or goes out, as staff choose', async ({ owner, gym }) => {
  await gym.setQuietNow();
  const phone = newPhone();
  const { id } = await gym.addPerson('Ann', 'Member', { phone });
  await owner.goto(`/people/${id}`);
  await owner.getByRole('button', { name: 'Conversation' }).click();
  await owner.getByRole('radio', { name: /^Text/ }).check();
  await expect(owner.getByText('It is quiet hours at the gym')).toBeVisible();
  await owner.getByLabel('Message', { exact: true }).fill('See you tomorrow');
  await owner.getByRole('button', { name: 'Send when quiet hours end' }).click();
  await expect(owner.getByRole('log', { name: thread }).getByText('Waiting to send')).toBeVisible();
  await owner.getByLabel('Message', { exact: true }).fill('The door is open');
  await owner.getByRole('button', { name: 'Send now' }).click();
  await expectSent(phone, 'The door is open');
  await expectSent(phone, 'See you tomorrow', 0);
});

test('a member writes on the member page once the gym allows it, and reads the answer there', async ({ owner, open, gym }) => {
  const alice = await gym.addMember('Alice', 'Member');
  const member = await open(alice);
  await member.goto('/member');
  await expect(member.getByRole('link', { name: 'Records' })).toBeVisible();
  await expect(member.getByRole('link', { name: 'Messages' })).toHaveCount(0);

  await owner.goto('/settings');
  await card(owner, 'Email and texts').getByRole('switch', { name: 'Members can write to you in the app' }).click();
  await expect(card(owner, 'Email and texts').getByRole('switch', { name: 'Members can write to you in the app' })).toBeChecked();
  await member.reload();
  await member.getByRole('link', { name: 'Messages' }).click();
  await member.getByLabel('Message', { exact: true }).fill('<b>Can I bring a friend?</b>');
  await member.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(member.getByRole('log')).toContainText('<b>Can I bring a friend?</b>');

  await owner.goto('/inbox');
  await owner.getByRole('link', { name: /Alice Member/ }).click();
  await expect(owner.getByRole('log')).toContainText('<b>Can I bring a friend?</b>');
  await expect(owner.getByRole('radio', { name: /In the app/ })).toBeChecked();
  await owner.getByLabel('Message', { exact: true }).fill('Of course');
  await owner.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(member.getByRole('log')).toContainText('Of course', { timeout: 20_000 });
  await expect(owner.getByRole('log')).toContainText(/· Read/, { timeout: 25_000 });
  await expectSent(alice.email, 'has answered you');
});

test('on a phone the list and a conversation take turns, and both fit', async ({ owner, gym }) => {
  await owner.setViewportSize({ width: 390, height: 844 });
  const phone = newPhone();
  await gym.addPerson('Ann', 'Member', { phone });
  await gym.receiveText(phone, `Look: https://example.com/${'long'.repeat(40)}`);
  await owner.goto('/inbox');
  await expectNoSidewaysScroll(owner);
  await owner.getByRole('link', { name: /Ann Member/ }).click();
  await expect(owner.getByRole('log', { name: thread })).toContainText('Look:');
  await expect(owner.getByRole('list', { name: 'Conversations' })).toBeHidden();
  await expectNoSidewaysScroll(owner);
  await owner.getByRole('link', { name: '← Inbox' }).click();
  await expect(owner.getByRole('list', { name: 'Conversations' })).toBeVisible();
});
