import { notified } from '../support/handset.ts';
import { ok, unique } from '../support/gym.ts';
import { expect, expectNoSidewaysScroll, test } from '../support/test.ts';
import { inDays } from '../support/time.ts';
import { card, dialog, PHONE, row } from '../support/web.ts';

test('the gym words a notification, and finds it in the log with the email it went along with', async ({ owner, gym }) => {
  const location = await gym.addLocation();
  const session = await gym.addClass(location.id, 'Morning Class', inDays(3));
  const mia = await gym.addMember('Mia', 'Member');
  await gym.book(session.id, mia.personId);
  const token = `FakePush[${unique('mia')}]`;
  await ok(mia.api.PUT('/v1/me/device', { body: { service: 'fake-push', token, platform: 'web' } }));

  await owner.goto('/messages/templates');
  const classes = owner.getByRole('list', { name: 'Classes', exact: true }).getByRole('listitem');
  await classes.getByRole('link', { name: 'Class canceled (app)', exact: true }).click();
  await expect(owner.getByText('Send me a test')).toHaveCount(0);
  await owner.getByLabel('Title').fill('No {{class.name}}');
  await owner.getByLabel('Message', { exact: true }).fill('Sorry, {{person.lastName}}!');
  await owner.getByRole('button', { name: 'Save template' }).click();
  await expect(owner.getByText('Unknown merge field: {{person.lastName}}').first()).toBeVisible();
  await owner.getByLabel('Message', { exact: true }).fill('Sorry! See you another day.');
  await expect(owner.getByTestId('preview')).toContainText('Sorry! See you another day.');
  await owner.getByRole('button', { name: 'Save template' }).click();
  await expect(owner.getByText('Template saved.')).toBeVisible();

  await ok(gym.owner.api.POST('/v1/orgs/{orgId}/class-sessions/{sessionId}/cancel', { params: { path: { orgId: gym.id, sessionId: session.id } } }));
  await expect.poll(() => notified({ token }), { timeout: 15_000 }).toHaveLength(1);
  await owner.goto('/messages');
  await owner.getByLabel('Channel').selectOption('push');
  await expect(row(owner, 'No Morning Class')).toContainText(/Mia Member.*OpenJim app.*App/);
  await expect(owner.getByRole('table', { name: 'Messages' }).getByRole('row')).toHaveCount(2);
  await owner.getByRole('button', { name: 'No Morning Class' }).click();
  await expect(dialog(owner)).toContainText('Service notification');
  await expect(dialog(owner)).toContainText('Sorry! See you another day.');
  await expect(dialog(owner)).not.toContainText('FakePush');
});

test('a coach chooses in the settings what the app tells them, and is offered only what can reach them', async ({ owner, open, gym }) => {
  const coach = await open(await gym.addCoach('Casey Coach'));
  await coach.goto('/settings');
  const mine = card(coach, 'My notifications');
  await expect(mine.getByRole('switch')).toHaveCount(2);
  await mine.getByRole('switch', { name: 'Cover' }).click();
  await expect(mine.getByRole('switch', { name: 'Cover' })).not.toBeChecked();
  await coach.reload();
  await expect(mine.getByRole('switch', { name: 'Cover' })).not.toBeChecked();
  await expect(mine.getByRole('switch', { name: 'My classes and appointments' })).toBeChecked();

  await owner.goto('/settings');
  await expect(card(owner, 'My notifications').getByRole('switch', { name: 'Inbox' })).toBeChecked();
});

test('a member chooses on the web what notifications are about', async ({ open, gym }) => {
  const mia = await gym.addMember('Mia', 'Member');
  const page = await open(mia);
  await page.setViewportSize(PHONE);
  await page.goto('/member/profile');
  const section = page.getByRole('region', { name: 'Notifications in the app' });
  await section.getByRole('switch', { name: 'Reminders' }).click();
  await expect(section.getByRole('switch', { name: 'Reminders' })).not.toBeChecked();
  await page.reload();
  await expect(section.getByRole('switch', { name: 'Reminders' })).not.toBeChecked();
  await expect(section.getByRole('switch', { name: 'Membership' })).toBeChecked();
  await expectNoSidewaysScroll(page);
});
