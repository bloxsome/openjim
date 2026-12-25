import { WEB } from '../support/env.ts';
import { newEmail, PASSWORD } from '../support/gym.ts';
import { linkSentTo } from '../support/outbox.ts';
import { expect, test } from '../support/test.ts';
import { alert, dialog, item, row } from '../support/web.ts';

test('add a lead, find them, and edit the profile', async ({ owner, gym }) => {
  await gym.addPerson('Alex', 'Member');
  await owner.goto('/people');
  await owner.getByRole('button', { name: 'Add person' }).first().click();
  await dialog(owner).getByLabel('First name').fill('Robin');
  await dialog(owner).getByLabel('Last name').fill('Lead');
  await dialog(owner).getByRole('button', { name: 'Add person' }).click();
  await expect(owner.getByRole('heading', { level: 1, name: 'Robin Lead' })).toBeVisible();

  await owner.getByRole('button', { name: 'Invite to sign up' }).click();
  await expect(alert(owner)).toContainText('Add an email address to this profile first');
  await owner.getByRole('button', { name: 'Edit details' }).click();
  await owner.getByLabel('Last name').fill('Regular');
  await owner.getByLabel('Phone (optional)').fill('555 0199');
  await owner.getByLabel('Status').selectOption('active');
  await owner.getByRole('button', { name: 'Save profile' }).click();
  await expect(owner.getByText('Profile saved.')).toBeVisible();
  await expect(owner.getByRole('heading', { level: 1, name: 'Robin Regular' })).toBeVisible();

  await owner.goto('/people');
  await expect(row(owner, 'Alex Member')).toBeVisible();
  await owner.getByRole('searchbox', { name: 'Search' }).fill('robin');
  await expect(row(owner, 'Alex Member')).toHaveCount(0);
  await expect(row(owner, 'Robin Regular')).toBeVisible();
});

test('an invited person takes over the profile staff made, but only with the code', async ({ owner, open, gym }) => {
  const email = newEmail('alex');
  const person = await gym.addPerson('Alex', 'Member', { email });
  await gym.sell(person.id, (await gym.addMonthlyPlan()).id);
  await owner.goto(`/people/${person.id}`);
  await owner.getByRole('button', { name: 'Invite to sign up' }).click();
  await expect(dialog(owner)).toContainText(`An email with the link is on its way to ${email}.`);
  const link = await dialog(owner).getByTestId('invite-link').innerText();
  expect(link).toContain(`${WEB}/join/${gym.slug}?code=`);
  expect(await linkSentTo(email, 'join')).toBe(link);

  const alex = await open();
  await alex.goto(link);
  await expect(alex.getByLabel('Email', { exact: true })).toHaveValue(email);
  const code = alex.getByLabel('Invite code (optional)');
  await expect(code).toHaveValue(new URL(link).searchParams.get('code')!);
  await alex.getByLabel('First name').fill('Alex');
  await alex.getByLabel('Last name').fill('Member');
  await alex.getByLabel('Password').fill(PASSWORD);
  await code.fill('');
  await alex.getByRole('button', { name: `Join ${gym.name}` }).click();
  await expect(alert(alex)).toBeVisible();
  await code.fill(new URL(link).searchParams.get('code')!);
  await alex.getByRole('button', { name: `Join ${gym.name}` }).click();
  await expect(alex).toHaveURL('/member');
  await expect(item(alex, 'Credits: Unlimited')).toContainText('Monthly Unlimited');
});

test('when no email can go out, the invite says why and shows the link to pass on', async ({ owner, gym }) => {
  // The development provider refuses this address for good, after which it is blocked.
  const person = await gym.addPerson('Rex', 'Reject', { email: 'reject@example.com' });
  await gym.write(person.id, 'Hello');
  await expect.poll(async () => (await gym.messagingOf(person.id)).blocked.length).toBe(1);
  await owner.goto(`/people/${person.id}`);
  await owner.getByRole('button', { name: 'Invite to sign up' }).click();
  await expect(dialog(owner)).toContainText(/No email was sent: .+\. Give Rex the link yourself\./);
  await expect(dialog(owner).getByTestId('invite-link')).toContainText(`${WEB}/join/`);
});

test('open-gym check-in is refused without a membership and possible anyway with a reason', async ({ owner, gym }) => {
  await gym.addLocation();
  const { id } = await gym.addPerson('Robin', 'Regular');
  await owner.goto(`/people/${id}`);
  await owner.getByRole('tab', { name: 'Check-ins' }).click();
  await expect(owner.getByText('No check-ins yet')).toBeVisible();
  await owner.getByRole('button', { name: 'Check in', exact: true }).click();
  await expect(alert(owner)).toContainText('No active membership');
  await owner.getByRole('button', { name: 'Check in anyway' }).click();
  await dialog(owner).getByLabel('Reason').fill('Pays at the desk later');
  await dialog(owner).getByRole('button', { name: 'Check in anyway' }).click();
  await expect(row(owner, 'Open gym')).toContainText('Main Floor');
});
