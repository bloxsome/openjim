import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Page } from '@playwright/test';
import { WEB } from '../support/env.ts';
import { newEmail, type Gym } from '../support/gym.ts';
import { expectSent, linkSentTo } from '../support/outbox.ts';
import { chooseOption, expect, expectNoSidewaysScroll, test } from '../support/test.ts';
import { inDays, inMinutes } from '../support/time.ts';
import { alert, dialog, item, nav, row } from '../support/web.ts';

const ONE_CLASS = { classes: 1, days: 14, classTypeIds: null };
const lead = (page: Page, name: string) => page.getByRole('article', { name });

async function fillIn(form: Page | ReturnType<Page['frameLocator']>, email: string, message?: string) {
  await form.getByLabel('First name').fill('Lena');
  await form.getByLabel('Last name').fill('Lead');
  await form.getByLabel('Email', { exact: true }).fill(email);
  if (message) await form.getByLabel('What would you like to know? (optional)').fill(message);
  await form.getByRole('button', { name: 'Send' }).click();
}

const enquire = async (page: Page, gym: Gym, email: string, message?: string, query = '') => {
  await page.goto(`/join/${gym.slug}/enquire${query}`);
  await fillIn(page, email, message);
  await expect(page.getByRole('status')).toContainText(`${gym.name} has your message`);
};

test('from the settings to a new member: form, email, free trial, roster and follow-up', async ({ owner, open, gym }) => {
  const location = await gym.addLocation();
  await gym.addWaiver();
  const session = await gym.addClass(location.id, 'Foundations', inDays(2));
  await gym.addClass(location.id, 'Open Lifting', inDays(3));

  await owner.goto('/settings');
  await owner.getByRole('switch', { name: 'Public enquiry form' }).click();
  await owner.getByRole('switch', { name: 'Free trials' }).click();
  await expect(owner.getByLabel('Number of classes')).toHaveValue('1');
  const link = await owner.getByTestId('enquiry-link').innerText();
  expect(link).toBe(`${WEB}/join/${gym.slug}/enquire`);

  const visitor = await open();
  const email = newEmail('lena');
  await enquire(visitor, gym, email, 'Is there parking?', '?utm_source=instagram');
  await expectSent(gym.owner.email, 'Is there parking?');

  await visitor.goto(await linkSentTo(email, 'trial'));
  await expect(visitor.getByText('I take part at my own risk.')).toBeVisible();
  await visitor.getByLabel('Your full name').fill('Lena Lead');
  await visitor.getByRole('button', { name: 'I agree' }).click();
  await item(visitor, 'Open Lifting').getByRole('button', { name: 'Book' }).click();
  await item(visitor, 'Open Lifting').getByRole('button', { name: 'Cancel' }).click();
  await dialog(visitor).getByRole('button', { name: 'Cancel class' }).click();
  await item(visitor, 'Foundations').getByRole('button', { name: 'Book' }).click();
  await expect(visitor.getByRole('heading', { name: 'You are booked' })).toBeVisible();
  await expect(visitor.getByRole('button', { name: 'Book', exact: true })).toHaveCount(0);
  await expectSent(email, 'Your free class: Foundations');

  await owner.goto(`/schedule/sessions/${session.id}`);
  await expect(row(owner, 'Lena Lead')).toContainText('Free trial');

  await owner.goto('/');
  await owner.getByRole('link', { name: 'Follow-ups due' }).click();
  const card = lead(owner, 'Lena Lead');
  await expect(card).toContainText('Is there parking?');
  await expect(card).toContainText('instagram');
  await expect(card).toContainText('Foundations');
  await card.getByRole('button', { name: 'Make member' }).click();
  await dialog(owner).getByRole('button', { name: 'Set to active' }).click();
  await expect(owner.getByText('No follow-ups due')).toBeVisible();
  await owner.getByRole('tab', { name: 'Won (1)' }).click();
  await lead(owner, 'Lena Lead').getByRole('link', { name: 'Lena Lead' }).click();
  const timeline = owner.getByRole('list', { name: 'Timeline' });
  for (const words of ['Became a member', 'Sent the enquiry form', 'New → Trial booked', 'Choose your free class']) await expect(timeline).toContainText(words);
});

test('staff work new leads from one screen', async ({ owner, open, gym }) => {
  const location = await gym.addLocation();
  await gym.addWaiver();
  await gym.setLeads({ trial: ONE_CLASS });
  await gym.addClass(location.id, 'Foundations', inDays(1));
  await gym.addTemplate({ name: 'Welcome', channel: 'email', category: 'transactional', subject: 'Come and see us', body: 'Hi {{person.firstName}}' });
  const people = new Map<string, string>();
  for (const name of ['Ada', 'Ben', 'Cleo', 'Dan']) people.set(name, (await gym.addPerson(name, 'Lead', { status: 'lead', leadSource: name === 'Dan' ? 'Friend' : 'Walk-in' })).email!);

  const desk = await open(await gym.addStaff('Front desk', 'Fran Desk'));
  await desk.goto('/');
  await nav(desk, 'Leads').click();
  await desk.getByRole('tab', { name: 'New (4)' }).click();

  await lead(desk, 'Ada Lead').getByRole('button', { name: 'Log' }).click();
  await dialog(desk).getByLabel('What happened').fill('Wants to start in spring');
  await dialog(desk).getByRole('button', { name: 'In a week' }).click();
  await dialog(desk).getByRole('button', { name: 'Save' }).click();
  await expect(desk.getByRole('tab', { name: 'Contacted (1)' })).toBeVisible();

  await lead(desk, 'Ben Lead').getByRole('button', { name: 'Message' }).click();
  await chooseOption(dialog(desk).getByLabel('Message to send'), 'Welcome');
  await dialog(desk).getByRole('button', { name: 'Send', exact: true }).click();
  await dialog(desk).getByRole('button', { name: 'Done' }).click();
  await expect(desk.getByRole('tab', { name: 'Contacted (2)' })).toBeVisible();
  await expectSent(people.get('Ben')!, 'Come and see us');

  await lead(desk, 'Cleo Lead').getByRole('button', { name: 'Book trial' }).click();
  await chooseOption(dialog(desk).getByLabel('Class', { exact: true }), 'Foundations');
  await expect(dialog(desk).getByLabel('Sign the waiver on arrival')).toBeChecked();
  await dialog(desk).getByRole('button', { name: 'Book class' }).click();
  await expect(desk.getByRole('tab', { name: 'Trial booked (1)' })).toBeVisible();

  await lead(desk, 'Dan Lead').getByRole('button', { name: 'Mark lost' }).click();
  await dialog(desk).getByLabel('Reason (optional)').fill('Moved away');
  await dialog(desk).getByRole('button', { name: 'Mark as lost' }).click();
  await expect(desk.getByText('Everyone has been contacted.')).toBeVisible();
  await desk.getByRole('tab', { name: 'Lost (1)' }).click();
  await expect(lead(desk, 'Dan Lead')).toContainText('Moved away');

  await owner.goto('/leads');
  await owner.getByRole('button', { name: 'Show as board' }).click();
  await expect(owner.getByRole('region', { name: 'Contacted' }).getByRole('article')).toHaveCount(2);
  await expect(owner.getByRole('region', { name: 'Trial booked' })).toContainText('Cleo Lead');
  await lead(owner, 'Ada Lead').getByRole('button', { name: 'Edit' }).click();
  await dialog(owner).getByLabel('Owner').selectOption({ label: 'Fran Desk' });
  await dialog(owner).getByRole('button', { name: 'Save lead' }).click();
  await expect(dialog(owner)).toHaveCount(0);
  await expect(lead(owner, 'Ada Lead')).toContainText('Fran Desk');
  await owner.getByLabel('Owner').selectOption({ label: 'Fran Desk' });
  await expect(owner.getByRole('article')).toHaveCount(1);
  await owner.getByLabel('Owner').selectOption('');
  await owner.getByLabel('Source').selectOption('Friend');
  await expect(owner.getByRole('article')).toHaveCount(0);

  await owner.getByRole('button', { name: 'Add lead' }).click();
  await dialog(owner).getByLabel('First name').fill('Eve');
  await dialog(owner).getByLabel('Last name').fill('Lead');
  await dialog(owner).getByLabel('Source (optional)').fill('Friend');
  await dialog(owner).getByRole('button', { name: 'Add lead' }).click();
  await expect(lead(owner, 'Eve Lead')).toBeVisible();
});

test('the form shows on the gym’s own website and on no other', async ({ open, gym, problems }) => {
  problems.allow(/frame-ancestors|Refused to frame|violates the following Content Security Policy/);
  const html = `<!doctype html><title>Our gym</title><h1>Contact us</h1><script async src="${WEB}/embed.js" data-gym="${gym.slug}"></script>`;
  const website = createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(html)).listen(0);
  const { port } = website.address() as AddressInfo;
  // To a browser these are two different sites.
  const [site, stranger] = [`http://localhost:${port}`, `http://127.0.0.1:${port}`];
  await gym.setLeads({ formEnabled: true, embedOrigins: [site] });
  const page = await open();

  await page.goto(`${site}/contact?utm_source=newsletter&utm_campaign=spring&private=1`);
  const frame = page.frameLocator('iframe');
  await expect(frame.getByLabel('First name')).toBeVisible();
  const height = () => page.locator('iframe').evaluate((e) => e.getBoundingClientRect().height);
  await expect.poll(height).not.toBe(600);
  const tall = await height();
  await fillIn(frame, newEmail('lena'));
  await expect(frame.getByRole('status')).toContainText('has your message');
  await expect.poll(height).toBeLessThan(tall);
  const [found] = await gym.leads();
  expect(found).toMatchObject({ source: 'newsletter', campaign: { campaign: 'spring', referrer: `localhost:${port}/contact` } });

  await page.goto(`${stranger}/contact`);
  await expect(page.locator('iframe')).toBeAttached();
  await expect(frame.getByLabel('First name')).toHaveCount(0);
  website.close();
});

test('nothing else can be framed, whatever way its address is written', async ({ gym }) => {
  const site = 'https://www.example.com';
  await gym.setLeads({ formEnabled: true, embedOrigins: [site] });
  const policy = async (path: string) => {
    const { headers } = await fetch(`${WEB}${path}`, { redirect: 'manual' });
    return [headers.get('content-security-policy'), headers.get('x-frame-options')];
  };
  expect(await policy(`/join/${gym.slug}/enquire`)).toEqual([`frame-ancestors ${site}`, null]);
  expect(await policy('/join/no-such-gym/enquire')).toEqual(["frame-ancestors 'none'", null]);
  for (const path of ['/', '/login', '/settings', '/member', '/trial', `/join/${gym.slug}`, `/join/${gym.slug}/enquire/x`, '/leads?x=/join/a/enquire', '/leads/join/a/enquire']) {
    expect(await policy(path), path).toEqual(["frame-ancestors 'none'", 'DENY']);
  }
  // Other spellings of the form's address may be answered or not, but never without a policy.
  for (const path of [`/join/${gym.slug}/enquire/`, `/JOIN/${gym.slug}/enquire`, `/join/${gym.slug}/%65nquire`, `/join/${gym.slug}%2fenquire`, `//join/${gym.slug}/enquire`, '/join/../settings', '/join/a%2f..%2f..%2fsettings%3f/enquire']) {
    const [csp] = await policy(path);
    const { status } = await fetch(`${WEB}${path}`, { redirect: 'manual' });
    if (status < 300 || status >= 400) expect(csp, `${status} ${path}`).toMatch(/^frame-ancestors ('none'|https:\/\/www\.example\.com)$/);
  }
  await gym.setLeads({ formEnabled: false });
  expect((await policy(`/join/${gym.slug}/enquire`))[0]).toBe("frame-ancestors 'none'");
});

test('says what is wrong with a link or a closed form', async ({ open, gym }) => {
  const page = await open();
  await page.goto(`/join/${gym.slug}/enquire`);
  await expect(alert(page)).toContainText('This gym has no enquiry form');
  await page.goto('/trial#made-up');
  await expect(alert(page)).toContainText('Ask the gym for a new one');
  await page.goto('/trial');
  await expect(alert(page)).toContainText('Part of this link is missing');
});

test('fits a phone', async ({ open, gym }) => {
  const location = await gym.addLocation();
  await gym.setLeads({ formEnabled: true, trial: ONE_CLASS, embedOrigins: ['https://www.example.com'] });
  await gym.addClass(location.id, 'Foundations', inMinutes(300));
  const visitor = await open();
  const staff = await open(gym.owner);
  for (const page of [visitor, staff]) await page.setViewportSize({ width: 390, height: 844 });
  const email = newEmail('a-rather-long-address-for-a-small-screen');
  await visitor.goto(`/join/${gym.slug}/enquire`);
  await expectNoSidewaysScroll(visitor);
  await fillIn(visitor, email, 'Do you have classes for people who have never lifted anything heavier than a shopping bag?');
  await visitor.goto(await linkSentTo(email, 'trial'));
  await expect(item(visitor, 'Foundations')).toBeVisible();
  await expectNoSidewaysScroll(visitor);
  await staff.goto('/leads');
  await expect(lead(staff, 'Lena Lead')).toBeVisible();
  await expectNoSidewaysScroll(staff);
  await staff.getByRole('button', { name: 'Show as board' }).click();
  await expect(staff.getByRole('region', { name: 'New' })).toBeVisible();
  await expectNoSidewaysScroll(staff);
  await lead(staff, 'Lena Lead').getByRole('link', { name: 'Lena Lead' }).click();
  await expect(staff.getByRole('list', { name: 'Timeline' })).toBeVisible();
  await expectNoSidewaysScroll(staff);
  await staff.goto('/settings#leads');
  await expect(staff.getByTestId('embed-code')).toBeVisible();
  await expectNoSidewaysScroll(staff);
});
