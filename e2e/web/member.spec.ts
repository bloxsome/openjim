import { newEmail, PASSWORD } from '../support/gym.ts';
import { chooseOption, expect, test } from '../support/test.ts';
import { inMinutes } from '../support/time.ts';
import { alert, dialog, item, row } from '../support/web.ts';

test('join, buy a pack, sign the waiver, book a class and cancel it', async ({ page, owner, gym }) => {
  await gym.takePayments();
  await gym.addWaiver();
  await gym.addPack();
  const { id: locationId } = await gym.addLocation();
  const session = await gym.addClass(locationId, 'Open Workshop', inMinutes(40));

  await page.goto(`/join/${gym.slug}`);
  const optIn = page.getByRole('checkbox', { name: `Send me news and offers from ${gym.name} by email and text` });
  await expect(optIn).not.toBeChecked();
  await optIn.check();
  await page.getByLabel('First name').fill('Jamie');
  await page.getByLabel('Last name').fill('Newcomer');
  await page.getByLabel('Email', { exact: true }).fill(newEmail('jamie'));
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: `Join ${gym.name}` }).click();
  await expect(page).toHaveURL('/member');
  await expect(page.getByText('Signed in as Jamie Newcomer')).toBeVisible();
  await expect(page.getByText('You have no active membership or class pack')).toBeVisible();
  await expect(page.getByRole('switch', { name: 'News and offers by email' })).toBeChecked();
  await expect(page.getByRole('switch', { name: 'News and offers by text' })).toBeChecked();

  const toBook = page.getByRole('list', { name: 'Classes to book' }).getByRole('listitem').filter({ hasText: 'Open Workshop' });
  await expect(toBook).toContainText('Plans that cover it: 10 Class Pack.');

  await page.getByRole('button', { name: 'Add a payment method' }).click();
  await page.getByLabel('Test payment method').selectOption('pm_fake_ok');
  await page.getByRole('button', { name: 'Save test payment method' }).click();
  await expect(page.getByText('Saved “Test card: always succeeds”.')).toBeVisible();
  await chooseOption(page.getByLabel('Plan'), '10 Class Pack');
  await page.getByRole('button', { name: 'Buy for $120.00' }).click();
  await expect(page.getByText('You bought 10 Class Pack.')).toBeVisible();
  await expect(item(page, 'Credits: 10 left')).toContainText('10 Class Pack');
  await expect(page.getByRole('list', { name: 'My invoices' }).getByRole('listitem')).toContainText('Paid');

  await toBook.getByRole('button', { name: 'Book', exact: true }).click();
  await expect(alert(page)).toContainText('These documents must be signed first: Liability Waiver');
  await expect(page.getByText('I take part at my own risk.')).toBeVisible();
  await page.getByLabel('Type your full name to sign “Liability Waiver”').fill('Jamie Newcomer');
  await page.getByRole('button', { name: 'Sign', exact: true }).click();
  await expect(page.getByText('All signed')).toBeVisible();

  await toBook.getByRole('button', { name: 'Book', exact: true }).click();
  const upcoming = page.getByRole('list', { name: 'My upcoming classes' }).getByRole('listitem').filter({ hasText: 'Open Workshop' });
  await expect(upcoming).toContainText('Booked');
  await expect(item(page, 'Credits: 9 left')).toBeVisible();
  await owner.goto(`/schedule/sessions/${session.id}`);
  await expect(row(owner, 'Jamie Newcomer')).toContainText('Booked');

  await upcoming.getByRole('button', { name: 'Cancel booking' }).click();
  await dialog(page).getByRole('button', { name: 'Cancel booking' }).click();
  await expect(page.getByText('You have not booked a class yet')).toBeVisible();
  await expect(item(page, 'Credits: 10 left')).toBeVisible();
});

test('news stays off unless the member asks for it, and a change is kept', async ({ open, gym }) => {
  const page = await open(await gym.addMember());
  await page.goto('/member');
  const news = page.getByRole('switch', { name: 'News and offers by email' });
  await expect(news).not.toBeChecked();
  const saved = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.ok());
  await news.click();
  await saved;
  await page.reload();
  await expect(news).toBeChecked();
});

test('a member who has no staff role is not shown the console', async ({ open, gym }) => {
  const page = await open(await gym.addMember());
  await page.goto('/people');
  await expect(page).toHaveURL('/member');
});
