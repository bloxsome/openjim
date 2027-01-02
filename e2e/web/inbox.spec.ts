import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { newPhone, ok, PASSWORD } from '../support/gym.ts';
import { expectSent } from '../support/outbox.ts';
import { chooseOption, expect, expectNoSidewaysScroll, loseNextAnswer, test } from '../support/test.ts';
import { alert, card, dialog, memberNav, PHONE } from '../support/web.ts';

const thread = 'Messages';
/** The way to the inbox, whose name ends with how many are unread. */
const menu = (page: Page) => page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: /^Inbox/ });

test('a text arrives without a reload, is answered, closed, and comes back when they write again', async ({ owner, gym }) => {
  await gym.allowMarketing();
  const phone = newPhone();
  await gym.addPerson('Ann', 'Member', { phone });
  await owner.goto('/inbox');
  await expect(owner.getByText('Nothing to answer')).toBeVisible();
  await gym.receiveText(phone, 'Is the 6 pm class on?');
  const inList = owner.getByRole('list', { name: 'Conversations' }).getByRole('link', { name: /Ann Member/ });
  await expect(inList).toContainText('Is the 6 pm class on?', { timeout: 20_000 });
  await expect(menu(owner)).toHaveAccessibleName('Inbox 1 unread', { timeout: 35_000 });
  await inList.click();
  await expect(owner.getByRole('log', { name: thread })).toContainText('Is the 6 pm class on?');
  await expect(inList).not.toContainText('Unread');
  await expect(menu(owner)).toHaveAccessibleName('Inbox');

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

  await menu(owner).click();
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
  // Now that it has been read, the same answer goes out if it is still wanted.
  await desk.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(desk.getByRole('log', { name: thread })).toContainText('No, sorry', { timeout: 25_000 });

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
  await expect(memberNav(member, 'Workouts')).toBeVisible();
  await expect(member.getByRole('link', { name: 'Messages' })).toHaveCount(0);

  await owner.goto('/settings');
  await card(owner, 'Email and texts').getByRole('switch', { name: 'Members can write to you in the app' }).click();
  await expect(card(owner, 'Email and texts').getByRole('switch', { name: 'Members can write to you in the app' })).toBeChecked();
  await member.reload();
  await member.getByRole('link', { name: 'Messages' }).click();
  await member.getByLabel('Message', { exact: true }).fill('<b>Can I bring a friend?</b>');
  await member.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(member.getByRole('log')).toContainText('<b>Can I bring a friend?</b>');
  await member.goto('/member');

  await owner.goto('/inbox');
  await owner.getByRole('link', { name: /Alice Member/ }).click();
  await expect(owner.getByRole('log')).toContainText('<b>Can I bring a friend?</b>');
  await expect(owner.getByRole('radio', { name: /In the app/ })).toBeChecked();
  await owner.getByLabel('Message', { exact: true }).fill('Of course');
  await owner.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(owner.getByRole('log')).toContainText('Of course');
  // Before they look: nobody is told of an answer they have read.
  await expectSent(alice.email, 'has answered you');
  await member.reload();
  await member.getByRole('link', { name: 'Messages new' }).click();
  await expect(member.getByRole('log')).toContainText('Of course');
  await memberNav(member, 'Profile').click();
  await expect(member.getByRole('link', { name: 'Messages', exact: true })).toBeVisible();
  await expect(owner.getByRole('log')).toContainText(/· Read/, { timeout: 25_000 });
});

test('an answer that arrived although its own answer was lost goes out twice only if somebody says so', async ({ owner, open, gym }) => {
  await gym.allowMarketing();
  await gym.setMessaging({ memberMessages: true });
  const phone = newPhone();
  const { id: personId } = await gym.addPerson('Ann', 'Member', { phone });
  const { id } = await ok(gym.owner.api.PUT('/v1/orgs/{orgId}/people/{personId}/conversation', { params: { path: { orgId: gym.id, personId } } }));
  await owner.goto(`/inbox/${id}`);
  const member = await open(await gym.addMember('Alice', 'Member'));
  await member.goto('/member/messages');

  for (const [page, path, again] of [
    [owner, '/orgs/*/conversations/*/replies', 'Send as another answer'],
    [member, '/my/orgs/*/conversation/messages', 'Send as another message'],
  ] as const) {
    const words = page.getByLabel('Message', { exact: true });
    const log = page.getByRole('log', { name: thread });
    await loseNextAnswer(page, path);
    await words.fill('See you at 5');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(alert(page)).toContainText('Could not reach the server');
    await words.fill('See you at 6');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(page.getByText('Your earlier try did arrive')).toBeVisible();
    await expect(log).toContainText('See you at 5');
    await expect(log).not.toContainText('See you at 6');
    await page.getByRole('button', { name: again }).click();
    await expect(log).toContainText('See you at 6');
    await expect(log.getByRole('article')).toHaveCount(2);
    await expect(words).toHaveValue('');

    // Emptying the field is the other way to say that this one is new.
    await loseNextAnswer(page, path);
    await words.fill('Bring a towel');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(alert(page)).toContainText('Could not reach the server');
    await words.fill('');
    await words.fill('And water');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(log).toContainText('And water');
    await expect(log.getByRole('article')).toHaveCount(4);
    await expect(words).toHaveValue('');
  }
  await expectSent(phone, 'See you at 5');
  await expectSent(phone, 'See you at 6');
});

test('who may only read the inbox is offered nothing else', async ({ open, gym }) => {
  const phone = newPhone();
  await gym.addPerson('Ann', 'Member', { phone });
  await gym.receiveText(phone, 'Is there parking?');
  await ok(gym.owner.api.POST('/v1/orgs/{orgId}/roles', { params: { path: { orgId: gym.id } }, body: { name: 'Reader', permissions: ['inbox.read'] } }));
  const reader = await open(await gym.addStaff('Reader'));
  await reader.goto('/inbox');
  await reader.getByRole('link', { name: /Ann Member/ }).click();
  await expect(reader.getByRole('log', { name: thread })).toContainText('Is there parking?');
  await expect(reader.getByRole('form', { name: 'Answer' })).toHaveCount(0);
  for (const name of ['Mark as done', 'Mark as unread']) await expect(reader.getByRole('button', { name })).toHaveCount(0);
  // Nobody who can answer has seen it.
  await expect(reader.getByRole('list', { name: 'Conversations' })).toContainText('Unread');
});

test('a conversation whose person deletes their account closes, with a word on why', async ({ owner, gym }) => {
  await gym.setMessaging({ memberMessages: true });
  const alice = await gym.addMember('Alice', 'Member');
  await ok(alice.api.POST('/v1/my/orgs/{orgId}/conversation/messages', { params: { path: { orgId: gym.id } }, body: { requestId: randomUUID(), body: 'Goodbye' } }));
  await owner.goto('/inbox');
  await owner.getByRole('link', { name: /Alice Member/ }).click();
  await owner.getByLabel('Message', { exact: true }).fill('We are sorry to see you go');
  await ok(alice.api.POST('/v1/me/deletion', { body: { password: PASSWORD } }));
  await owner.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(owner.getByText('This conversation is no longer here')).toBeVisible();
  await expect(owner.getByText('Nothing to answer')).toBeVisible({ timeout: 20_000 });
});

test('a parent writes about the child they chose, and staff see whom it is about', async ({ owner, open, gym }) => {
  await gym.setMessaging({ memberMessages: true });
  const pat = await gym.addMember('Pat', 'Lee');
  const { childId } = await gym.addFamily(pat.personId);
  const parent = await open(pat);
  await parent.goto('/member');
  await parent.getByLabel('Show and book for').selectOption(childId);
  await parent.getByRole('link', { name: 'Messages' }).click();
  await expect(card(parent, 'Messages about Kim')).toBeVisible();
  await parent.getByLabel('Message', { exact: true }).fill('Kim is ill today');
  await parent.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(parent.getByRole('log')).toContainText('Kim is ill today');
  await parent.getByLabel('Show and book for').selectOption('');
  await expect(card(parent, `Messages with ${gym.name}`)).not.toContainText('Kim is ill today');

  await owner.goto('/inbox');
  await owner.getByRole('link', { name: /Kim Lee/ }).click();
  await expect(owner.getByRole('log')).toContainText('Kim is ill today');
  await expect(owner.getByRole('log')).toContainText('Pat Lee');
});

test('on a phone the list and a conversation take turns, and both fit', async ({ owner, gym }) => {
  await owner.setViewportSize(PHONE);
  const phone = newPhone();
  await gym.addPerson('Ann', 'Member', { phone });
  await gym.receiveText(phone, `Look: https://example.com/${'long'.repeat(40)}`);
  await owner.goto('/inbox');
  await expectNoSidewaysScroll(owner);
  await owner.getByRole('link', { name: /Ann Member/ }).click();
  await expect(owner.getByRole('log', { name: thread })).toContainText('Look:');
  await expect(owner.getByRole('list', { name: 'Conversations' })).toBeHidden();
  await expectNoSidewaysScroll(owner);
  await expect(menu(owner)).toHaveAttribute('aria-current', 'page');
  await owner.getByRole('link', { name: '← Inbox' }).click();
  await expect(owner.getByRole('list', { name: 'Conversations' })).toBeVisible();
});

test('a tab nobody sees asks for nothing, and reads at once when it is looked at again', async ({ owner }) => {
  await owner.clock.install();
  await owner.goto('/inbox');
  await expect(owner.getByText('Nothing to answer')).toBeVisible();
  const show = (state: 'visible' | 'hidden') =>
    owner.evaluate((now) => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: now });
      document.dispatchEvent(new Event('visibilitychange'));
    }, state);
  let reads = 0;
  owner.on('request', (request) => (reads += request.url().includes('/v1/') ? 1 : 0));

  await owner.clock.runFor(11_000);
  await expect.poll(() => reads).toBeGreaterThan(0);
  await show('hidden');
  await owner.waitForLoadState('networkidle');
  reads = 0;
  await owner.clock.runFor(120_000);
  expect(reads).toBe(0);
  await show('visible');
  await expect.poll(() => reads).toBeGreaterThan(0);
});
