import { ok } from '../support/gym.ts';
import { openPhone } from '../support/phone.ts';
import { expect, test } from '../support/test.ts';
import { inDays, inMinutes } from '../support/time.ts';

test('a guardian signs, buys, books and checks in for a child, and switches back', async ({ open, gym }) => {
  await gym.takePayments();
  await gym.addMonthlyPlan();
  const location = await gym.addLocation();
  await gym.addClass(location.id, 'Kids Class', inMinutes(10));
  const pat = await gym.addMember('Pat', 'Lee');
  await gym.addCard(pat.personId);
  await gym.addFamily(pat.personId);
  const phone = await openPhone(open, pat);
  await phone.button('For me. Switch person').click();
  await gym.addWaiver();
  await phone.radio('Kim').click();

  // The child's waiver, which does not keep the guardian from their own pages.
  await expect(phone.text('Sign for Kim')).toBeVisible();
  await expect(phone.radio('Pat Lee (me)')).toBeVisible();
  await phone.field('Type your own full name to sign for Kim').fill('Pat Lee');
  await phone.button('Sign Liability Waiver').click();

  await phone.tab('Membership').click();
  await expect(phone.text('Kim’s memberships')).toBeVisible();
  await phone.button('Buy Monthly Unlimited').click();
  await phone.button(/^Pay \$/).click();
  await expect(phone.text('Payment received')).toBeVisible();
  await phone.button('Book a class').click();
  await phone.button(/^Kids Class/).click();
  await phone.button(/^Book/).click();
  await phone.page.goto('/check-in');
  await expect(phone.text('Kim’s code')).toBeVisible();
  await phone.button('Check in to Kids Class').click();
  await expect(phone.text('Kim is checked in to Kids Class.')).toBeVisible();

  await phone.button('For Kim. Switch person').click();
  await phone.radio('Pat Lee (me)').click();
  await expect(phone.text('Sign your waiver')).toBeVisible();
  await phone.field('Type your full name to sign').fill('Pat Lee');
  await phone.button('Sign Liability Waiver').click();
  // My bookings is a view of the schedule tab.
  await phone.tab('Schedule').click();
  await phone.tab('My bookings').click();
  await expect(phone.text('No check-ins yet')).toBeVisible();
  await phone.tab('Membership').click();
  await expect(phone.text('Memberships you pay for')).toBeVisible();
  await expect(phone.text('Kim Lee: Monthly Unlimited')).toBeVisible();
});

test('the codes of guardian and child both work without a connection, and the child’s leaves the phone with the right to it', async ({ open, gym }) => {
  const pat = await gym.addMember('Pat', 'Lee');
  const family = await gym.addFamily(pat.personId);
  const phone = await openPhone(open, pat, '/check-in');
  await expect(phone.text(/New code in/)).toBeVisible();
  await phone.button('For me. Switch person').click();
  await phone.radio('Kim').click();
  await phone.tab('Check in').click();
  await expect(phone.text('Kim’s code')).toBeVisible();

  await phone.page.context().route('**/v1/**', (route) => route.abort());
  await phone.page.reload();
  await expect(phone.text('Kim’s code')).toBeVisible();
  await phone.radio('Pat Lee (me)').click();
  await expect(phone.text(/New code in/)).toBeVisible();
  await expect(phone.text('Kim’s code')).toBeHidden();
  await phone.radio('Kim').click();
  await phone.page.context().unroute('**/v1/**');

  const kept = () => phone.page.evaluate((childId) => Object.keys(localStorage).filter((key) => key.includes(childId)), family.childId);
  expect(await kept()).toHaveLength(1);
  await ok(gym.owner.api.DELETE('/v1/orgs/{orgId}/families/{familyId}/members/{personId}', { params: { path: { orgId: gym.id, familyId: family.id, personId: family.childId } } }));
  await phone.page.reload();
  await expect(phone.tab('Check in')).toBeVisible();
  await expect(phone.text('Kim’s code')).toBeHidden();
  await expect.poll(kept).toEqual([]);
  await expect(phone.button(/Switch person/)).toBeHidden();
});

test('signing out leaves nothing of the children on the phone', async ({ open, gym }) => {
  const location = await gym.addLocation();
  await gym.addClass(location.id, 'Kids Class', inDays(1));
  const pat = await gym.addMember('Pat', 'Lee');
  const { childId } = await gym.addFamily(pat.personId);
  const phone = await openPhone(open, pat, '/check-in');
  await phone.button('For me. Switch person').click();
  await phone.radio('Kim').click();
  await phone.tab('Check in').click();
  await expect(phone.text('Kim’s code')).toBeVisible();
  const kept = () => phone.page.evaluate((id) => Object.entries(localStorage).filter((entry) => entry.join().includes(id)).length, childId);
  await expect.poll(kept).toBeGreaterThan(0);
  await phone.tab('Profile').click();
  await phone.button('Sign out').click();
  await expect.poll(kept).toBe(0);
});
