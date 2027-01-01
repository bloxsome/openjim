import type { Page } from '@playwright/test';
import { WEB } from '../support/env.ts';
import { Gym, newEmail, ok, PASSWORD, unique } from '../support/gym.ts';
import { linkSentTo, outbox } from '../support/outbox.ts';
import { expect, test } from '../support/test.ts';
import { alert, dialog, item, nav, row } from '../support/web.ts';

const home = (page: Page, gymName: string) => page.getByRole('heading', { level: 1, name: gymName, exact: true });

/** A secret in the address must not stay in the history or reach other sites. */
async function expectTokenGone(page: Page) {
  await expect.poll(() => new URL(page.url()).search).not.toContain('token');
  await expect(page.locator('meta[name=referrer]')).toHaveAttribute('content', 'no-referrer');
}

async function inviteStaff(page: Page, name: string, email: string, role: string): Promise<string> {
  await page.goto('/settings');
  const card = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Staff', exact: true }) });
  await card.getByLabel('Name', { exact: true }).fill(name);
  await card.getByLabel('Email', { exact: true }).fill(email);
  await card.getByLabel('Role', { exact: true }).selectOption({ label: role });
  await card.getByRole('button', { name: 'Send invite' }).click();
  await expect(dialog(page)).toContainText(`An email with the link is on its way to ${email}.`);
  const link = await dialog(page).getByTestId('invite-link').innerText();
  await dialog(page).getByRole('button', { name: 'Done' }).click();
  return link;
}

test('the way to set up a gym is only shown where the server allows it', async ({ page }) => {
  const link = page.getByRole('link', { name: 'Set up your gym' });
  await page.goto('/login');
  await expect(link).toBeVisible();
  await page.route('**/v1/auth/registration', (route) => route.fulfill({ json: { open: false } }));
  await page.reload();
  await expect(link).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
});

test('a new gym has its prices in the currency its owner chose', async ({ page }) => {
  const gymName = unique('Vas Edzőterem');
  await page.goto('/register');
  await page.getByLabel('Gym name').fill(gymName);
  await page.getByLabel('Currency of your prices').selectOption('HUF');
  await page.getByLabel('Your name').fill('Olive Owner');
  await page.getByLabel('Email', { exact: true }).fill(newEmail('olive'));
  await page.getByLabel(/^Password/).fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(home(page, gymName)).toBeVisible();
  await page.goto('/settings');
  await expect(page.getByText('Default currency: HUF')).toBeVisible();
});

test('a new gym owner registers, confirms their email and signs out', async ({ page, context }) => {
  const gymName = unique('Iron Temple');
  const email = newEmail('olive');
  await page.goto('/register');
  await page.getByLabel('Gym name').fill(gymName);
  await page.getByLabel('Your name').fill('Olive Owner');
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel(/^Password/).fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(home(page, gymName)).toBeVisible();
  await expect(page.getByText('Add your first location')).toBeVisible();

  const first = await linkSentTo(email, 'verify-email');
  await page.getByRole('button', { name: 'Send the link again' }).click();
  await expect(page.getByText(`A new link is on its way to ${email}`)).toBeVisible();
  const second = await linkSentTo(email, 'verify-email', first);
  const tab = await context.newPage();
  await tab.goto(first);
  await expect(tab.getByText('This link has expired or was replaced by a newer one')).toBeVisible();
  await tab.goto(second);
  await expect(tab.getByText('Your email address is confirmed.')).toBeVisible();
  await expectTokenGone(tab);
  await tab.reload();
  await expect(tab.getByText('Your email address is confirmed.')).toBeVisible();

  await page.reload();
  await expect(home(page, gymName)).toBeVisible();
  await expect(page.getByLabel('Confirm your email')).toHaveCount(0);

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL('/login');
  await page.goto('/people');
  await expect(page).toHaveURL('/login');
});

test('staff invites: copy the link, send again, withdraw', async ({ owner }) => {
  const email = newEmail('carl');
  const first = await inviteStaff(owner, 'Carl Coach', email, 'Coach');
  expect(await linkSentTo(email, 'invite')).toBe(first);

  await item(owner, email).getByRole('button', { name: 'Send again' }).click();
  const second = await dialog(owner).getByTestId('invite-link').innerText();
  expect(second).not.toBe(first);
  await dialog(owner).getByRole('button', { name: 'Copy link' }).click();
  await expect(dialog(owner)).toContainText('Copied');
  expect(await owner.evaluate(() => navigator.clipboard.readText())).toBe(second);
  await dialog(owner).getByRole('button', { name: 'Done' }).click();

  const visitor = await owner.context().newPage();
  await visitor.goto(first);
  await expect(visitor.getByText('This invite has expired or was already used')).toBeVisible();

  await item(owner, email).getByRole('button', { name: 'Withdraw' }).click();
  await dialog(owner).getByRole('button', { name: 'Withdraw invite' }).click();
  await expect(item(owner, email)).toHaveCount(0);
  await visitor.goto(second);
  await expect(visitor.getByText('This invite has expired or was already used')).toBeVisible();
  // In a new tab, as this one remembers the link it was opened with.
  const bare = await owner.context().newPage();
  await bare.goto('/invite');
  await expect(bare.getByText('This link is not complete')).toBeVisible();
});

test('someone without an account accepts a staff invite and gets the role’s permissions', async ({ owner, open, gym }) => {
  const email = newEmail('carl');
  const link = await inviteStaff(owner, 'Carl Coach', email, 'Coach');
  const carl = await open();
  await carl.goto(link);
  await expect(carl.getByText(`Join the staff of ${gym.name}`)).toBeVisible();
  await expectTokenGone(carl);
  await carl.reload();
  await expect(carl.getByLabel('Your name')).toHaveValue('Carl Coach');
  await carl.getByLabel('Choose a password').fill(PASSWORD);
  await carl.getByRole('button', { name: 'Accept and sign in' }).click();
  await expect(home(carl, gym.name)).toBeVisible();
  await expect(nav(carl, 'People')).toBeVisible();
  await expect(nav(carl, 'Messages')).toHaveCount(0);

  await carl.goto(link);
  await expect(carl.getByText('This invite has expired or was already used')).toBeVisible();
  await owner.goto('/settings');
  await expect(row(owner, 'Carl Coach')).toBeVisible();
  await expect(owner.getByRole('list', { name: 'Open invites' })).toHaveCount(0);

  await owner.getByRole('button', { name: 'Remove Carl Coach' }).click();
  await owner.getByRole('button', { name: 'Take off the staff' }).click();
  await expect(row(owner, 'Carl Coach')).toHaveCount(0);
  await carl.goto('/');
  await expect(home(carl, gym.name)).toHaveCount(0);
});

test('someone with an account accepts with its password, in a browser where another person is signed in', async ({ owner, open, gym }) => {
  const dana = (await Gym.create('Other Gym')).owner;
  const link = await inviteStaff(owner, 'Dana Desk', dana.email, 'Front desk');
  const carl = await gym.addStaff('Coach', 'Carl Coach');
  const page = await open(carl);
  await page.goto(link);
  await expect(page.getByText(`You are signed in as ${carl.email}`)).toBeVisible();
  await expect(page.getByText('already has an OpenJim account')).toBeVisible();
  await page.getByLabel('Password', { exact: true }).fill('not-the-password');
  await page.getByRole('button', { name: 'Accept and sign in' }).click();
  await expect(alert(page)).toContainText('Incorrect password for this account');

  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Accept and sign in' }).click();
  await expect(home(page, gym.name)).toBeVisible();
  await expect(nav(page, 'Messages')).toBeVisible();
  const me = await ok(dana.api.GET('/v1/me'));
  expect(me.memberships.map((m) => m.org.name)).toContain(gym.name);
  expect(me.memberships).toHaveLength(2);
});

test('forgotten password: the same answer for anyone, a link that works once, and the old password is dead', async ({ page, open, gym }) => {
  const nobody = newEmail('nobody');
  const { email } = gym.owner;
  const changed = 'another-long-password';
  await page.goto('/login');
  await page.getByRole('link', { name: 'Forgot password?' }).click();
  await expect(page.getByRole('heading', { name: 'Forgot your password?' })).toBeVisible();
  await page.getByLabel('Email').fill(nobody);
  await page.getByRole('button', { name: 'Send me a link' }).click();
  await expect(page.getByText(`If there is an account for ${nobody}, a link is on its way.`)).toBeVisible();
  await page.getByRole('button', { name: 'Use another email address' }).click();
  await page.getByLabel('Email').fill(email);
  await page.getByRole('button', { name: 'Send me a link' }).click();
  await expect(page.getByText(`If there is an account for ${email}, a link is on its way.`)).toBeVisible();

  const link = await linkSentTo(email, 'reset-password');
  expect(await outbox(nobody)).toEqual([]);
  await page.goto(link);
  await expectTokenGone(page);
  await page.reload();
  await page.getByLabel('New password').fill(changed);
  await page.getByRole('button', { name: 'Save and sign in' }).click();
  await expect(home(page, gym.name)).toBeVisible();
  await page.goto(link);
  await page.getByLabel('New password').fill(changed);
  await page.getByRole('button', { name: 'Save and sign in' }).click();
  await expect(page.getByText('This link has expired or was already used. Ask for a new one.')).toBeVisible();

  const elsewhere = await open();
  await elsewhere.goto('/login');
  await elsewhere.getByLabel('Email').fill(email);
  await elsewhere.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await elsewhere.getByRole('button', { name: 'Sign in' }).click();
  await expect(alert(elsewhere)).toContainText('Incorrect email or password');
  await elsewhere.getByLabel('Password', { exact: true }).fill(changed);
  await elsewhere.getByRole('button', { name: 'Sign in' }).click();
  await expect(home(elsewhere, gym.name)).toBeVisible();
});

test('links that carry a secret send no referrer', async ({ page, gym }) => {
  const referrers: string[] = [];
  page.on('request', (r) => referrers.push(r.headers().referer ?? ''));
  for (const path of ['/invite', '/reset-password', '/verify-email']) await page.goto(`${WEB}${path}?token=secret-token`);
  await page.goto(`${WEB}/booking/secret-token`);
  await page.goto(`${WEB}/join/${gym.slug}?code=secret-token`);
  expect(referrers.filter((r) => r.includes('secret-token'))).toEqual([]);
});

test('no answer leaves its type for the browser to guess', async ({ request }) => {
  const script = /\/_next\/static\/[^"]+\.js/.exec(await (await request.get('/login')).text())![0];
  for (const path of ['/login', '/', '/nothing-here', script, '/embed.js', '/v1/openapi.json', '/v1/nothing-here']) {
    const answer = await request.get(path, { maxRedirects: 0 });
    expect(answer.headers()['x-content-type-options'], path).toBe('nosniff');
  }
});

test('signing out that did not reach the server is not shown as done', async ({ open, gym }) => {
  for (const [who, home] of [[gym.owner, '/'], [await gym.addMember(), '/member']] as const) {
    const page = await open(who);
    await page.goto(`${WEB}${home}`);
    await page.route('**/v1/auth/logout', (route) => route.abort());
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(alert(page)).toContainText('You are still signed in');
    await page.unroute('**/v1/auth/logout');
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page).toHaveURL(`${WEB}/login`);
  }
});

test('who is signed in is asked once per visit, and never answered with who was before', async ({ page, gym }) => {
  const mia = await gym.addMember('Mia', 'Berg');
  let asked = 0;
  page.on('request', (r) => {
    if (new URL(r.url()).pathname === '/v1/me') asked++;
  });
  const signIn = async (email: string) => {
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();
  };

  await page.goto('/');
  await expect(page).toHaveURL(/\/login/);
  await signIn(gym.owner.email);
  await expect(home(page, gym.name)).toBeVisible();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login/);
  await signIn(mia.email);
  await expect(page.getByText(`Signed in as ${mia.name}`)).toBeVisible();

  asked = 0;
  await page.reload();
  await expect(page.getByText(`Signed in as ${mia.name}`)).toBeVisible();
  expect(asked).toBe(1);
});

test('signing in while the server is out of reach says so and can be tried again', async ({ page, gym, problems }) => {
  problems.allow(/ERR_CONNECTION_REFUSED/);
  await page.route('**/v1/auth/login', (route) => route.abort('connectionrefused'), { times: 1 });
  await page.goto('/login');
  await page.getByLabel('Email').fill(gym.owner.email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(alert(page)).toHaveText('Could not reach the server. Check your connection and try again.');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(home(page, gym.name)).toBeVisible();
});

test('whoever uses the web app can get its source code', async ({ owner, gym, open }) => {
  const visitor = await open();
  const pages = [
    { page: owner, at: '/' },
    { page: visitor, at: '/login' },
    { page: visitor, at: `/join/${gym.slug}` },
  ];
  for (const { page, at } of pages) {
    await page.goto(at);
    const opened = page.waitForEvent('popup');
    await page.getByRole('link', { name: 'Source code' }).click();
    await expect(await opened).toHaveURL(/\/health$/);
  }
});

test('a public page asks once for what it shows, before its scripts run', async ({ page, gym }) => {
  const asked: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes('/v1/')) asked.push(new URL(r.url()).pathname);
  });
  await page.route('**/*.js', async (route) => {
    await expect.poll(() => asked).toHaveLength(1);
    await route.continue();
  });
  await page.goto(`/join/${gym.slug}`);
  await expect(page.getByRole('heading', { name: `Join ${gym.name}` })).toBeVisible();
  expect(asked).toEqual([`/v1/public/orgs/${gym.slug}`]);
});
