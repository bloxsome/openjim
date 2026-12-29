import type { Page } from '@playwright/test';
import { ok, type Gym } from '../support/gym.ts';
import { chooseOption, expect, expectNoSidewaysScroll, test } from '../support/test.ts';
import { inDays, inMinutes } from '../support/time.ts';
import { alert, card, dialog, item, memberNav, PHONE, row } from '../support/web.ts';

/** Whom the front desk sees when it scans the code on the page. */
async function whoseCode(page: Page, gym: Gym): Promise<string> {
  const value = (await page.getByTestId('rotating-code').getAttribute('data-code'))!;
  return (await ok(gym.owner.api.POST('/v1/orgs/{orgId}/checkins/scan', { params: { path: { orgId: gym.id } }, body: { value } }))).firstName;
}

test('staff start a family with a child who has only a name, choose who pays, and sell to the child on that card', async ({ owner, gym }) => {
  await gym.takePayments();
  await gym.addMonthlyPlan();
  await gym.addWaiver();
  const pat = await gym.addMember('Pat', 'Lee');
  await gym.addCard(pat.personId);

  await owner.goto(`/people/${pat.personId}`);
  await owner.getByRole('button', { name: 'Start a family' }).click();
  await dialog(owner).getByLabel('First name').fill('Kim');
  await dialog(owner).getByRole('button', { name: 'Start family' }).click();
  await expect(item(owner, 'Kim Lee')).toContainText('Child');
  await expect(item(owner, 'Pat Lee')).toContainText('Guardian');

  // The only guardian cannot leave a child behind.
  await item(owner, 'Pat Lee').getByRole('button', { name: 'Take out' }).click();
  await dialog(owner).getByRole('button', { name: 'Take out' }).click();
  await expect(alert(owner)).toContainText('without a guardian');
  await owner.keyboard.press('Escape');

  await owner.getByLabel('Who pays for the family').selectOption('Pat Lee');
  await card(owner, 'Family').getByRole('button', { name: 'Save' }).click();
  await expect(item(owner, 'Pat Lee')).toContainText('Pays for the family');

  await owner.getByRole('link', { name: 'Kim Lee' }).click();
  await expect(owner.getByRole('heading', { name: 'Kim Lee' })).toBeVisible();
  // A child has no account, and nothing here offers one.
  await expect(owner.getByText('A child: guardians act for them')).toBeVisible();
  await expect(owner.getByRole('button', { name: 'Invite to sign up' })).toHaveCount(0);
  await owner.getByRole('tab', { name: 'Memberships' }).click();
  await expect(owner.getByText('pays for the family. Their saved methods can be used for Kim too.')).toBeVisible();
  await owner.getByRole('button', { name: 'Sell a plan' }).click();
  await chooseOption(dialog(owner).getByLabel('Payment'), 'of Pat Lee');
  await dialog(owner).getByRole('button', { name: /^Sell for/ }).click();
  await expect(row(owner, 'Monthly Unlimited')).toContainText('charged to Pat Lee');
  // Another plan is charged to the same card, unless staff choose otherwise.
  await gym.addMonthlyPlan('Monthly Plus', 9000);
  await owner.reload();
  await row(owner, 'Monthly Unlimited').getByRole('button', { name: 'Change plan' }).click();
  await expect(dialog(owner).getByLabel('Payment').locator('option:checked')).toContainText('of Pat Lee');
  await owner.keyboard.press('Escape');
  await owner.getByRole('tab', { name: 'Invoices' }).click();
  await expect(row(owner, 'Monthly Unlimited')).toContainText('Paid by Pat Lee');

  await owner.getByRole('tab', { name: 'Waivers' }).click();
  await owner.getByRole('button', { name: 'Record signature' }).click();
  await expect(dialog(owner).getByLabel('Signer’s full name')).toHaveValue('Pat Lee');
  await dialog(owner).getByLabel(/^I saw Pat read and sign/).check();
  await dialog(owner).getByRole('button', { name: 'Record signature' }).click();
  await expect(row(owner, 'Pat Lee')).toContainText('As guardian of Kim Lee');

  // At the till Pat's card is offered for Kim, but never as the first choice.
  await gym.addProduct((await gym.addLocation()).id, 'Water', [{ priceAmount: 250 }], 3);
  await owner.goto('/till');
  await owner.getByRole('region', { name: 'Products', exact: true }).getByRole('button', { name: 'Water' }).click();
  const cart = owner.getByRole('region', { name: 'Cart' });
  await owner.getByRole('searchbox').fill('Kim');
  await owner.getByRole('button', { name: /Kim Lee/ }).click();
  await expect(cart.getByRole('button', { name: /^Take \$2\.50 in cash/ })).toBeVisible();
  await cart.getByRole('button', { name: /^Charge .*, of Pat Lee$/ }).click();
  await expect(cart.getByRole('heading', { name: 'Sold for $2.50' })).toBeVisible();

  // Out of the family, the membership would be charged to somebody who no longer pays for Kim.
  await owner.goto(`/people/${pat.personId}`);
  await item(owner, 'Kim Lee').getByRole('button', { name: 'Take out' }).click();
  await dialog(owner).getByRole('button', { name: 'Take out' }).click();
  await expect(alert(owner)).toContainText('Monthly Unlimited');
});

test('a guardian signs, buys, books and shows the code for a child on the member page, and switches back', async ({ open, gym }) => {
  await gym.takePayments();
  await gym.addMonthlyPlan();
  await gym.addWaiver();
  const location = await gym.addLocation();
  await gym.addClass(location.id, 'Kids Class', inDays(2));
  const pat = await gym.addMember('Pat', 'Lee');
  await gym.addCard(pat.personId);
  const { childId } = await gym.addFamily(pat.personId);

  const page = await open(pat);
  await page.setViewportSize(PHONE);
  await page.goto('/member');
  await page.getByLabel('Show and book for').selectOption('Kim Lee');
  await expect(page.getByText('Everything below is about Kim, until you switch back.')).toBeVisible();
  await page.getByLabel(/Type your own full name to sign “Liability Waiver” for Kim/).fill('Pat Lee');
  await page.getByRole('button', { name: 'Sign', exact: true }).click();
  await expect(card(page, 'Waivers')).toContainText('All signed');
  // Every page stays about Kim.
  await page.getByRole('link', { name: 'Buy a plan' }).click();
  await expect(page.getByLabel('Show and book for')).toHaveValue(childId);
  await page.getByRole('button', { name: /^Buy for/ }).click();
  await expect(card(page, 'Kim’s memberships')).toContainText('Paid by Pat Lee');
  await memberNav(page, 'Profile').click();
  await expect(card(page, 'Kim’s details')).toContainText('Kim Lee');
  await expect(card(page, 'Messages from the gym')).toHaveCount(0);
  await memberNav(page, 'Schedule').click();
  await item(page, 'Kids Class').getByRole('button', { name: 'Book' }).click();
  await expect(card(page, 'Kim’s upcoming classes')).toContainText('Kids Class');
  await page.getByRole('button', { name: 'Show code' }).click();
  expect(await whoseCode(page, gym)).toBe('Kim');
  await expectNoSidewaysScroll(page);

  // Still about Kim after a reload. Back at Pat, none of it is Pat's but the bill.
  await page.reload();
  await expect(card(page, 'Kim’s upcoming classes')).toContainText('Kids Class');
  await page.getByLabel('Show and book for').selectOption('Pat Lee (me)');
  await expect(card(page, 'Upcoming classes')).toContainText('You have not booked a class yet');
  await expect(page.getByLabel(/Type your full name to sign/)).toBeVisible();
  await memberNav(page, 'Membership').click();
  await expect(card(page, 'Memberships you pay for')).toContainText('Kim Lee: Monthly Unlimited');
  await expect(card(page, 'Invoices')).toContainText('for Kim Lee');
  await page.getByRole('button', { name: 'Show code' }).click();
  expect(await whoseCode(page, gym)).toBe('Pat');
  await expectNoSidewaysScroll(page);
});

test('the page behind the gym’s poster checks in each child of a guardian', async ({ open, gym }) => {
  const location = await gym.addLocation();
  const kids = await gym.addClass(location.id, 'Kids Class', inMinutes(10));
  const pat = await gym.addMember('Pat', 'Lee');
  const { childId } = await gym.addFamily(pat.personId);
  await gym.book(kids.id, childId);
  const page = await open(pat);
  await page.goto('/check-in');
  await expect(page.getByText('You have no booking that is open for check-in now.')).toBeVisible();
  const kim = card(page, `Kim at ${gym.name}`);
  await kim.getByRole('button', { name: 'Check in' }).click();
  await expect(kim.getByText('Checked in')).toBeVisible();
});

test('a guardian who does not pay cannot buy for the child online, and is told what to do', async ({ open, gym }) => {
  await gym.takePayments();
  await gym.addMonthlyPlan();
  const pat = await gym.addMember('Pat', 'Lee');
  await gym.addCard(pat.personId);
  await gym.addFamily(pat.personId, 'Kim', { pays: false });
  const page = await open(pat);
  await page.goto('/member/membership');
  await expect(card(page, 'Buy a plan').getByRole('button', { name: /^Buy for/ })).toBeVisible();
  await page.getByLabel('Show and book for').selectOption('Kim Lee');
  await expect(card(page, 'Buy a plan for Kim')).toContainText('Nobody is set up to pay for your family.');
  await expect(page.getByRole('button', { name: /^Buy for/ })).toBeHidden();
  await memberNav(page, 'Schedule').click();
  await expect(page.getByText('Kim has no active membership or class pack. Ask the gym about one.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Buy a plan' })).toHaveCount(0);
});
