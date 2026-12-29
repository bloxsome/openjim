import { newEmail, PASSWORD } from '../support/gym.ts';
import { apiPath, chooseOption, expect, test } from '../support/test.ts';
import { dayAt, dayName, inMinutes } from '../support/time.ts';
import { alert, card, dialog, item, memberNav, PHONE, row } from '../support/web.ts';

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

  const toBook = page.getByRole('list', { name: 'Classes to book' }).getByRole('listitem').filter({ hasText: 'Open Workshop' });
  await expect(toBook).toContainText('Plans that cover it: 10 Class Pack.');

  await page.getByRole('link', { name: 'Buy a plan' }).click();
  await page.getByRole('button', { name: 'Add a payment method' }).click();
  await page.getByLabel('Test payment method').selectOption('pm_fake_ok');
  await page.getByRole('button', { name: 'Save test payment method' }).click();
  await expect(page.getByText('Saved “Test card: always succeeds”.')).toBeVisible();
  await chooseOption(page.getByLabel('Plan'), '10 Class Pack');
  await page.getByRole('button', { name: 'Buy for $120.00' }).click();
  await expect(page.getByText('You bought 10 Class Pack.')).toBeVisible();
  await expect(item(page, 'Credits: 10 left')).toContainText('10 Class Pack');
  await expect(page.getByRole('list', { name: 'My invoices' }).getByRole('listitem')).toContainText('Paid');

  await memberNav(page, 'Schedule').click();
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
  await expect(toBook.getByRole('button', { name: 'Book', exact: true })).toBeVisible();

  await memberNav(page, 'Profile').click();
  await expect(page.getByRole('switch', { name: 'News and offers by email' })).toBeChecked();
  await expect(page.getByRole('switch', { name: 'News and offers by text' })).toBeChecked();
});

test('news stays off unless the member asks for it, and a change is kept', async ({ open, gym }) => {
  const page = await open(await gym.addMember());
  await page.goto('/member/profile');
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

test('classes are booked one day at a time, and the day stays chosen on coming back and on a reload', async ({ open, gym }) => {
  const { id: locationId } = await gym.addLocation();
  await gym.addDaily(locationId, 'Yoga');
  await gym.addDaily(locationId, 'Rowing', { startTime: '17:00' });
  const mia = await gym.addMember('Mia', 'Member');
  await gym.sell(mia.personId, (await gym.addMonthlyPlan()).id);
  const page = await open(mia);
  await page.goto('/member');
  const days = page.getByRole('group', { name: 'Day' });
  const book = page.getByRole('button', { name: 'Book', exact: true });
  await expect(days.getByRole('button')).toHaveCount(14);
  // Nothing today, so it starts with tomorrow.
  await expect(days.getByRole('button', { name: /^Today .*: no classes$/ })).toHaveAttribute('aria-pressed', 'false');
  await expect(days.getByRole('button', { name: / 2 classes$/ }).first()).toHaveAttribute('aria-pressed', 'true');
  await expect(book).toHaveCount(2);

  // "Saturday, January 2" is on the button as "Sat 2 January".
  const [weekday, month, date] = dayName(dayAt(4, '12:00')).split(/,? /);
  const fourth = days.getByRole('button', { name: `${weekday!.slice(0, 3)} ${date} ${month}: 2 classes`, exact: true });
  await fourth.click();
  await expect(fourth).toHaveAttribute('aria-pressed', 'true');
  await expect(book).toHaveCount(2);
  const yoga = page.getByRole('list', { name: 'Classes to book' }).getByRole('listitem').filter({ hasText: 'Yoga' });
  await yoga.getByRole('button', { name: 'Book', exact: true }).click();
  await expect(yoga.getByText('Booked', { exact: true })).toBeVisible();
  await expect(book).toHaveCount(1);
  await expect(page.getByRole('list', { name: 'My upcoming classes' }).getByRole('listitem')).toContainText('Yoga');

  await memberNav(page, 'Membership').click();
  await expect(card(page, 'My memberships')).toContainText('Monthly Unlimited');
  await page.goBack();
  await expect(fourth).toHaveAttribute('aria-pressed', 'true');
  await page.reload();
  await expect(fourth).toHaveAttribute('aria-pressed', 'true');
});

test('many bookings do not push booking off the page', async ({ open, gym }) => {
  const { id: locationId } = await gym.addLocation();
  await gym.addDaily(locationId, 'Yoga');
  const mia = await gym.addMember('Mia', 'Member');
  for (const session of (await gym.sessions(8)).slice(0, 5)) await gym.book(session.id, mia.personId);
  const page = await open(mia);
  await page.goto('/member');
  const booked = page.getByRole('list', { name: 'My upcoming classes' }).getByRole('listitem');
  await expect(booked).toHaveCount(2);
  await page.getByRole('button', { name: 'Show all 5 classes' }).click();
  await expect(booked).toHaveCount(5);
});

test.describe('on a phone', () => {
  test.use({ viewport: PHONE });

  test('the bar leads to every page and to the code, and plans are one tap away without a membership', async ({ open, gym }) => {
    await gym.addPack();
    const page = await open(await gym.addMember());
    await page.setViewportSize(PHONE);
    await page.goto('/member');
    await expect(page.getByRole('link', { name: 'Buy a plan' })).toBeInViewport({ ratio: 1 });
    await page.getByRole('link', { name: 'Buy a plan' }).click();
    await expect(page).toHaveURL('/member/membership#buy-a-plan');
    await expect(card(page, 'Buy a plan').getByText('10 Class Pack')).toBeInViewport({ ratio: 1 });

    const code = page.getByRole('img', { name: 'Your check-in code' });
    for (const [name, url] of [['Profile', '/member/profile'], ['Workouts', '/member/workouts'], ['Membership', '/member/membership'], ['Schedule', '/member']] as const) {
      await page.getByRole('button', { name: 'Show code' }).click();
      await expect(code).toBeInViewport({ ratio: 1 });
      await expect(memberNav(page, name)).toBeInViewport({ ratio: 1 });
      await memberNav(page, name).click();
      await expect(page).toHaveURL(url);
      await expect(memberNav(page, name)).toHaveAttribute('aria-current', 'page');
      await expect(code).toHaveCount(0);
    }
    await memberNav(page, 'Workouts').click();
    await page.getByRole('link', { name: 'Records' }).click();
    await expect(page).toHaveURL('/member/records');
    await expect(memberNav(page, 'Workouts')).toHaveAttribute('aria-current', 'true');
  });
});

test('links made when everything was on one page lead to where it is now', async ({ open, gym }) => {
  await gym.takePayments();
  await gym.addPack();
  const page = await open(await gym.addMember());
  await page.goto('/member#buy-a-plan');
  await expect(page).toHaveURL('/member/membership#buy-a-plan');
  await expect(card(page, 'Buy a plan')).toContainText('10 Class Pack');
  await page.goto(`/member?gym=${gym.id}`);
  await expect(page).toHaveURL(`/member/membership?gym=${gym.id}`);
  await expect(page.getByRole('button', { name: 'Add a payment method' })).toBeVisible();
  await page.goto('/member?setup=canceled');
  await expect(page.getByText('Adding a payment method was canceled. Nothing was saved.')).toBeVisible();
  await expect(page).toHaveURL('/member/membership');
});

test('a link to a member page leads there after signing in, and no other address is followed', async ({ open, gym }) => {
  await gym.addPack();
  const mia = await gym.addMember('Mia', 'Member');
  const signIn = async (address: string) => {
    const page = await open();
    await page.goto(address);
    await page.getByLabel('Email').fill(mia.email);
    await page.getByLabel('Password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();
    return page;
  };
  await expect(await signIn(`/member/membership?gym=${gym.id}#buy-a-plan`)).toHaveURL(`/member/membership?gym=${gym.id}#buy-a-plan`);
  for (const next of ['https://other.example/member', '//other.example', '/member//other.example', '/member.other.example']) {
    await expect(await signIn(`/login?next=${encodeURIComponent(next)}`)).toHaveURL('/member');
  }
});

test('the start page says that a payment failed, and leads to the membership', async ({ open, gym }) => {
  const mia = await gym.addMember('Mia', 'Member');
  await gym.sell(mia.personId, (await gym.addMonthlyPlan()).id);
  const page = await open(mia);
  await page.route(apiPath('/my/orgs/*/subscriptions'), async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: (await response.json()).map((s: object) => ({ ...s, status: 'past_due' })) });
  });
  await page.goto('/member');
  await expect(alert(page)).toContainText('A payment for Monthly Unlimited failed.');
  await page.getByRole('link', { name: 'See membership' }).click();
  await expect(item(page, 'Monthly Unlimited').first()).toContainText('A payment failed. Choose another payment method to try again.');
});

test('a member changes their name and phone number; the documents they signed are on the same page', async ({ open, gym }) => {
  await gym.addWaiver();
  const page = await open(await gym.addMember('Mia', 'Member'));
  await page.goto('/member/profile');
  const details = card(page, 'My details');
  await details.getByRole('button', { name: 'Edit' }).click();
  await details.getByLabel('Last name').fill('Berg');
  await details.getByLabel('Phone').fill('+1 555 0100');
  await details.getByRole('button', { name: 'Save' }).click();
  await expect(details).toContainText('Mia Berg');
  await page.getByLabel('Type your full name to sign “Liability Waiver”').fill('Mia Berg');
  await page.getByRole('button', { name: 'Sign', exact: true }).click();
  await expect(card(page, 'Waivers')).toContainText('All signed');
  await page.reload();
  await expect(details).toContainText('+1 555 0100');
});
