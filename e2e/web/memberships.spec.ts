import { ok } from '../support/gym.ts';
import { chooseOption, expect, expectNoSidewaysScroll, test } from '../support/test.ts';
import { inDays, wallClock } from '../support/time.ts';
import { dialog, item, row } from '../support/web.ts';

const day = (n: number) => wallClock(inDays(n)).date;

test('put a membership on hold with a fee, decide about its bookings, and end the hold', async ({ owner, gym }) => {
  const { id: locationId } = await gym.addLocation();
  const plan = await gym.addMonthlyPlan();
  const mia = await gym.addMember('Mia', 'Member');
  await gym.sell(mia.personId, plan.id);
  const session = await gym.addClass(locationId, 'Yoga', inDays(3));
  await ok(mia.api.POST('/v1/my/orgs/{orgId}/reservations', { params: { path: { orgId: gym.id } }, body: { sessionId: session.id } }));

  await owner.goto('/plans');
  await row(owner, 'Monthly Unlimited').getByRole('button', { name: 'Edit' }).click();
  await dialog(owner).getByLabel(/^Fee while on hold/).fill('10');
  await dialog(owner).getByRole('button', { name: 'Save changes' }).click();
  await expect(dialog(owner)).toBeHidden();

  await owner.goto(`/people/${mia.personId}?tab=memberships`);
  const membership = row(owner, 'Monthly Unlimited');
  await membership.getByRole('button', { name: 'Put on hold' }).click();
  await dialog(owner).getByLabel('Runs again on (optional)').fill(day(10));
  await dialog(owner).getByLabel('Reason').selectOption('injury');
  await expect(dialog(owner).getByTestId('hold-effect')).toContainText('$10.00 is charged when the hold begins');
  await expect(dialog(owner).getByText('One booking in this time')).toBeVisible();
  await dialog(owner).getByLabel('What happens to it').selectOption('cancel');
  await dialog(owner).getByRole('button', { name: 'Put on hold' }).click();
  await expect(dialog(owner)).toBeHidden();
  await expect(membership).toContainText('On hold');
  await expect(membership).toContainText(/On hold from .* until /);

  await owner.goto('/billing');
  const held = owner.getByRole('table', { name: 'Memberships on hold' }).getByRole('row').filter({ hasText: 'Mia Member' });
  await expect(held).toContainText('Injury or illness');
  await expect(row(owner, 'Monthly Unlimited: hold fee')).toContainText('$10.00');
  await held.getByRole('link', { name: 'Mia Member' }).click();
  await membership.getByRole('button', { name: 'Change hold' }).click();
  await dialog(owner).getByLabel('Runs again on (optional)').fill(day(20));
  await expect(dialog(owner).getByTestId('hold-effect')).toContainText('$10.00');
  await dialog(owner).getByRole('button', { name: 'Save' }).click();
  await expect(dialog(owner)).toBeHidden();
  await membership.getByRole('button', { name: 'End hold' }).click();
  await dialog(owner).getByRole('button', { name: 'End the hold' }).click();
  await expect(membership.getByRole('button', { name: 'Put on hold' })).toBeVisible();
  await expect(membership).not.toContainText('On hold from');
});

test('a member asks for a hold on a phone, and staff approve it', async ({ owner, open, gym }) => {
  await owner.goto('/settings');
  await owner.getByLabel('Members and holds').selectOption('request');
  await owner.getByLabel('Longest hold for members (days)').fill('30');
  await owner.getByRole('button', { name: 'Save membership rules' }).click();
  await expect(owner.getByText('Rules saved.').last()).toBeVisible();
  const plan = await gym.addMonthlyPlan();
  const mia = await gym.addMember('Mia', 'Member');
  await gym.sell(mia.personId, plan.id);

  const page = await open(mia);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/member');
  await page.getByRole('button', { name: 'Ask for a hold' }).click();
  await expect(dialog(page).getByRole('button', { name: 'Send request' })).toBeDisabled();
  await dialog(page).getByLabel('First day on hold').fill(day(2));
  await dialog(page).getByLabel('Runs again on').fill(day(12));
  await dialog(page).getByLabel('Message to the gym (optional)').fill('Off to the sea');
  await expect(dialog(page).getByTestId('hold-effect')).toContainText('then runs until');
  await dialog(page).getByRole('button', { name: 'Send request' }).click();
  await expect(item(page, 'Monthly Unlimited').first()).toContainText('Hold asked for');
  await expectNoSidewaysScroll(page);

  await owner.goto('/billing');
  await owner.getByRole('table', { name: 'Memberships on hold' }).getByRole('link', { name: 'Mia Member' }).click();
  await owner.getByRole('button', { name: 'Approve hold' }).click();
  await expect(dialog(owner)).toContainText('Off to the sea');
  await dialog(owner).getByRole('button', { name: 'Approve' }).click();
  await expect(dialog(owner)).toBeHidden();
  await expect(row(owner, 'Monthly Unlimited')).toContainText('On hold from');
  await page.reload();
  await expect(item(page, 'Monthly Unlimited').first()).toContainText('On hold from');
  await expect(page.getByRole('button', { name: 'End hold' })).toHaveCount(0);
});

test('change the plan now for the exact amount shown, and at the renewal', async ({ owner, gym }) => {
  await gym.takePayments();
  const basic = await gym.addMonthlyPlan('Basic', 6000);
  await gym.addMonthlyPlan('Plus', 12_000);
  const { id } = await gym.addPerson('Alex', 'Member');
  await gym.sell(id, basic.id);
  await owner.goto(`/people/${id}?tab=memberships`);
  await owner.getByLabel('Test payment method').selectOption('pm_fake_ok');
  await owner.getByRole('button', { name: 'Save test payment method' }).click();
  await expect(item(owner, 'Test card: always succeeds')).toBeVisible();

  await row(owner, 'Basic').getByRole('button', { name: 'Change plan' }).click();
  const preview = dialog(owner).getByTestId('switch-preview');
  await expect(preview).toContainText('Unused time on Basic');
  await expect(preview).toContainText('To pay now$60.00');
  await chooseOption(dialog(owner).getByLabel('Payment'), 'Test card: always succeeds');
  await dialog(owner).getByRole('button', { name: 'Change plan and take $60.00' }).click();
  await expect(dialog(owner)).toBeHidden();
  await expect(row(owner, 'Plus')).toContainText('for $120.00');

  await row(owner, 'Plus').getByRole('button', { name: 'Change plan' }).click();
  await expect(preview).toContainText('To return$60.00');
  await expect(dialog(owner).getByRole('button', { name: 'Change plan and return $60.00' })).toBeEnabled();
  await dialog(owner).getByLabel('When').selectOption('renewal');
  await expect(preview).toContainText(/To pay on .*\$60\.00/);
  await dialog(owner).getByRole('button', { name: 'Change plan', exact: true }).click();
  await expect(row(owner, 'Plus')).toContainText('Changes to Basic when it renews');
  await owner.setViewportSize({ width: 390, height: 844 });
  await expectNoSidewaysScroll(owner);
  await row(owner, 'Plus').getByRole('button', { name: 'Call off change' }).click();
  await dialog(owner).getByRole('button', { name: 'Keep Plus' }).click();
  await expect(row(owner, 'Plus')).not.toContainText('Changes to Basic');
});

test('sell a membership that starts later at a gym with one billing day', async ({ owner, gym }) => {
  await gym.addLocation();
  await gym.setBilling({ billingDay: 1 });
  await gym.addMonthlyPlan('Monthly Unlimited', 31_000);
  const { id } = await gym.addPerson('Robin', 'Regular');
  await owner.goto(`/people/${id}?tab=memberships`);
  await owner.getByRole('button', { name: 'Sell a plan' }).click();
  await chooseOption(dialog(owner).getByLabel('Plan'), 'Monthly Unlimited');
  const month = wallClock(inDays(40)).date.slice(0, 7);
  await dialog(owner).getByLabel('First day').fill(`${month}-02`);
  await expect(dialog(owner).getByTestId('first-charge')).toContainText(/covers (2[78]|29|30) days/);
  await dialog(owner).getByLabel('First day').fill(`${month}-01`);
  await dialog(owner).getByRole('button', { name: 'Sell for $310.00' }).click();
  await expect(dialog(owner)).toBeHidden();
  await expect(row(owner, 'Monthly Unlimited')).toContainText('Not started');
  await expect(row(owner, 'Monthly Unlimited')).toContainText('Starts');
});

test('members change their own plan as the gym allows, and staff see who did', async ({ owner, open, gym }) => {
  await gym.takePayments();
  const { id: locationId } = await gym.addLocation();
  const basic = await gym.addMonthlyPlan('Basic', 6000);
  await gym.addMonthlyPlan('Coaches only', 1000);
  const { id: yogaId } = await ok(gym.owner.api.POST('/v1/orgs/{orgId}/class-types', { params: { path: { orgId: gym.id } }, body: { name: 'Yoga' } }));
  await gym.addMonthlyPlan('Yoga Plus', 12_000, { classTypeIds: [yogaId] });
  const mia = await gym.addMember('Mia', 'Member');
  await gym.addCard(mia.personId);
  await gym.sell(mia.personId, basic.id);
  const session = await gym.addClass(locationId, 'Rowing', inDays(3));
  await ok(mia.api.POST('/v1/my/orgs/{orgId}/reservations', { params: { path: { orgId: gym.id } }, body: { sessionId: session.id } }));
  const page = await open(mia);
  await page.goto('/member');
  const membership = item(page, 'Basic').first();
  await expect(membership.getByRole('button', { name: 'Cancel membership' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Change plan' })).toHaveCount(0);

  await owner.goto('/settings');
  await owner.getByLabel('Members and their plan').selectOption('now');
  await expect(owner.getByTestId('open-plans')).toContainText('Members cannot change to any plan yet.');
  await owner.getByRole('button', { name: 'Save membership rules' }).click();
  await expect(owner.getByText('Rules saved.').last()).toBeVisible();
  await owner.getByTestId('open-plans').getByRole('link', { name: 'Plans page' }).click();
  await row(owner, 'Yoga Plus').getByRole('button', { name: 'Edit' }).click();
  await dialog(owner).getByLabel(/^Members can change to this plan themselves/).check();
  await dialog(owner).getByRole('button', { name: 'Save changes' }).click();
  await expect(row(owner, 'Yoga Plus')).toContainText('Members can change to it');

  await page.reload();
  await page.getByRole('button', { name: 'Change plan' }).click();
  const preview = dialog(page).getByTestId('switch-preview');
  await expect(preview).toContainText(/To pay on .*\$120\.00/);
  await expect(dialog(page).getByLabel('New plan').getByRole('option')).toHaveText([/^Yoga Plus/]);
  await dialog(page).getByRole('button', { name: 'Change plan', exact: true }).click();
  await expect(page.getByText(/Changes to Yoga Plus when it renews/)).toBeVisible();
  await owner.goto(`/people/${mia.personId}?tab=memberships`);
  await expect(row(owner, 'Basic')).toContainText('Changes to Yoga Plus when it renews, planned by Mia Member');
  await page.getByRole('button', { name: 'Withdraw change' }).click();
  await dialog(page).getByRole('button', { name: 'Keep Basic' }).click();
  await expect(page.getByText(/Changes to Yoga Plus/)).toHaveCount(0);

  // At once, on a phone: the booking that the new plan does not pay for goes first.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Change plan' }).click();
  await dialog(page).getByLabel('When').selectOption('now');
  await expect(dialog(page).getByText(/^Yoga Plus does not pay for this booking/)).toBeVisible();
  await expect(dialog(page).getByText(/^Rowing/)).toBeVisible();
  const pay = dialog(page).getByRole('button', { name: 'Change plan and pay $60.00' });
  await expect(pay).toBeDisabled();
  await page.keyboard.press('Escape');
  const [booking] = await ok(mia.api.GET('/v1/my/orgs/{orgId}/reservations', { params: { path: { orgId: gym.id } } }));
  await ok(mia.api.DELETE('/v1/my/orgs/{orgId}/reservations/{reservationId}', { params: { path: { orgId: gym.id, reservationId: booking!.id } } }));
  await page.getByRole('button', { name: 'Change plan' }).click();
  await dialog(page).getByLabel('When').selectOption('now');
  await expect(preview).toContainText('Unused time on Basic');
  await pay.click();
  await expect(dialog(page)).toBeHidden();
  await expect(item(page, 'Yoga Plus').first()).toContainText('$120.00');
  await expectNoSidewaysScroll(page);
  await owner.reload();
  await expect(row(owner, 'Yoga Plus')).toContainText(/Changed from Basic on .* by Mia Member \(member\)/);
});

test('whoever pays for a membership changes its plan, not the adult it is for', async ({ open, gym }) => {
  await gym.setBilling({ memberPlanChanges: 'renewal' });
  await gym.takePayments();
  const basic = await gym.addMonthlyPlan('Basic', 6000);
  await gym.addMonthlyPlan('Plus', 12_000, { membersMayChoose: true });
  const [pat, ann] = [await gym.addMember('Pat', 'Lee'), await gym.addMember('Ann', 'Lee')];
  const card = await gym.addCard(pat.personId);
  const { id: familyId } = await gym.addFamily(pat.personId);
  await ok(gym.owner.api.POST('/v1/orgs/{orgId}/families/{familyId}/members', { params: { path: { orgId: gym.id, familyId } }, body: { personId: ann.personId, role: 'adult' } }));
  await gym.sell(ann.personId, basic.id, card.id);

  const anns = await open(ann);
  await anns.goto('/member');
  await expect(anns.getByText('Paid by Pat Lee').first()).toBeVisible();
  await expect(anns.getByRole('button', { name: 'Change plan' })).toHaveCount(0);

  const pats = await open(pat);
  await pats.goto('/member');
  await item(pats, 'Ann Lee: Basic').getByRole('button', { name: 'Change plan' }).click();
  await expect(dialog(pats).getByLabel('When')).toHaveCount(0);
  await dialog(pats).getByRole('button', { name: 'Change plan', exact: true }).click();
  await expect(item(pats, 'Ann Lee: Basic')).toContainText('Changes to Plus when it renews');
  await anns.reload();
  await expect(anns.getByText('Changes to Plus when it renews, planned by Pat Lee')).toBeVisible();
  await expect(anns.getByRole('button', { name: 'Withdraw change' })).toHaveCount(0);
});
