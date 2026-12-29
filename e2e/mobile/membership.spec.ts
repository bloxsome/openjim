import { openPhone, type Phone } from '../support/phone.ts';
import { expect, loseNextAnswer, test, type Open } from '../support/test.ts';
import { Gym, ok, PASSWORD } from '../support/gym.ts';
import { dateIn, inDays } from '../support/time.ts';

/** A new member at the checkout of a pack of two classes for $30.00. */
async function buyingPack(open: Open, gym: Gym): Promise<Phone> {
  await gym.takePayments();
  await gym.addPack('2-class pack', 2, 3000);
  const phone = await openPhone(open, await gym.addMember());
  await phone.tab('Membership').click();
  await phone.button('Buy 2-class pack').click();
  return phone;
}

/** At the checkout, by someone who has nothing saved to pay with yet. */
async function saveFirstMethod(phone: Phone, label: string): Promise<void> {
  // The screen below has a button of the same name until this one covers it.
  await expect(phone.text(/^You have no saved payment method yet/)).toBeVisible();
  await phone.topButton('Add payment method').click();
  await phone.saveTestMethod(label);
}

test('a declined card, then another one that pays for the pack', async ({ open, gym }) => {
  const phone = await buyingPack(open, gym);
  await expect(phone.text(/\$30\.00/)).toBeVisible();
  await saveFirstMethod(phone, 'Test card: always declined');
  await phone.button(/^Pay /).click();
  await expect(phone.text('Payment failed')).toBeVisible();
  await expect(phone.text(/The payment was declined/)).toBeVisible();
  await phone.button('Use another payment method').click();
  await phone.saveTestMethod('Test card: always succeeds');
  await expect(phone.button('Save test method')).toBeHidden();
  await phone.button(/^Pay /).click();
  await expect(phone.text('Payment received')).toBeVisible();
  await expect(phone.text('2 class credits')).toBeVisible();
  await phone.button('Book a class').click();
  await phone.tab('Membership').click();
  await expect(phone.text('2 credits remaining')).toBeVisible();
  await expect(phone.text('Paid', { exact: true })).toBeVisible();
});

test('paying again after a lost answer buys the pack once', async ({ open, gym }) => {
  const phone = await buyingPack(open, gym);
  await saveFirstMethod(phone, 'Test card: always succeeds');
  await loseNextAnswer(phone.page, '/my/orgs/*/subscriptions');
  await phone.button(/^Pay /).click();
  await expect(phone.text(/Could not reach the server/)).toBeVisible();
  await phone.button(/^Pay /).click();
  await expect(phone.text('Payment received')).toBeVisible();
  await phone.button('Back to membership').click();
  await expect(phone.text('2 credits remaining')).toHaveCount(1);
});

test('buy a membership, cancel it, undo that, and bill it to another method', async ({ open, gym }) => {
  await gym.takePayments();
  await gym.addMonthlyPlan('Monthly unlimited');
  const phone = await openPhone(open, await gym.addMember());
  await phone.tab('Membership').click();
  await phone.button('Add payment method').click();
  await phone.saveTestMethod('Test card: always succeeds');
  await expect(phone.text(/ending 4242 was saved\./)).toBeVisible();
  await phone.button('Buy Monthly unlimited').click();
  await phone.button(/^Pay /).click();
  await expect(phone.text('Payment received')).toBeVisible();
  await phone.button('Back to membership').click();
  await expect(phone.text(/Renews/)).toBeVisible();

  await phone.button('Cancel membership').click();
  await phone.button('Keep membership').click();
  await phone.button('Cancel membership').click();
  await phone.radio('Moving away').click();
  const sent = phone.page.waitForRequest(/\/cancel$/);
  await phone.button('Cancel membership').click();
  expect((await sent).postDataJSON()).toEqual({ atPeriodEnd: true, reason: 'moving' });
  await expect(phone.text(/Cancels on /)).toBeVisible();
  await phone.button('Undo cancellation of Monthly unlimited').click();
  await expect(phone.text('Monthly unlimited will keep renewing.')).toBeVisible();

  await phone.button('Add payment method').click();
  await phone.saveTestMethod('Test bank debit: settles later');
  await expect(phone.text(/was saved\./)).toBeVisible();
  await phone.button('Change payment method').click();
  await expect(phone.text('Charge this membership to')).toBeVisible();
  const choices = phone.page.getByRole('radio').filter({ visible: true });
  await expect(choices).toHaveCount(2);
  await phone.page.getByRole('radio', { checked: false }).filter({ visible: true }).click();
  await expect(phone.text(/is now billed to/)).toBeVisible();
});

test('two gyms: switch between them; one without a payment provider sends people to the front desk', async ({ open, gym }) => {
  const other = await Gym.create('Second Gym');
  await gym.addPack('2-class pack', 2);
  const alice = await gym.addMember('Alice', 'Member');
  await ok(alice.api.POST('/v1/public/orgs/{slug}/join', { params: { path: { slug: other.slug } }, body: { firstName: 'Alice', lastName: 'Member', email: alice.email, password: PASSWORD } }));
  const phone = await openPhone(open, alice);
  await phone.tab('Profile').click();
  await phone.radio(gym.name).click();
  await phone.tab('Membership').click();
  await expect(phone.text('2-class pack')).toBeVisible();
  await phone.tab('Profile').click();
  await phone.radio(other.name).click();
  await phone.tab('Membership').click();
  await expect(phone.text('No plans on sale')).toBeVisible();
  await phone.button('Add payment method').click();
  await expect(phone.text(/pay at the front desk/)).toBeVisible();
  // The choice is remembered.
  await phone.page.reload();
  await phone.tab('Profile').click();
  await expect(phone.radio(other.name)).toBeChecked();
});

test('ask for a hold, have it approved, and see when the membership renews then', async ({ open, gym }) => {
  await gym.setBilling({ memberHolds: 'request', memberHoldMaxDays: 60 });
  const { id: locationId } = await gym.addLocation();
  const plan = await gym.addMonthlyPlan('Monthly unlimited');
  const mia = await gym.addMember('Mia', 'Member');
  const { subscription } = await gym.sell(mia.personId, plan.id);
  const session = await gym.addClass(locationId, 'Yoga', inDays(3));
  await gym.reserve(mia, session.id);
  const phone = await openPhone(open, mia);
  await phone.tab('Membership').click();
  await phone.button('Ask for a hold').click();
  await phone.radio('Injury or illness').click();
  await phone.field('Message to the gym (optional)').fill('Broken toe');
  await expect(phone.text('Nothing is charged while it lasts.')).toBeVisible();
  await expect(phone.text('You have a booking in this time')).toBeVisible();
  await expect(phone.button('Send request')).toBeDisabled();
  await phone.radio('Cancel it').click();
  await phone.button('Send request').click();
  await expect(phone.text('Hold asked for')).toBeVisible();
  await expect(phone.button('Withdraw request')).toBeVisible();

  const [asked] = await ok(gym.owner.api.GET('/v1/orgs/{orgId}/holds', { params: { path: { orgId: gym.id } } }));
  const approved = await ok(gym.owner.api.POST('/v1/orgs/{orgId}/holds/{holdId}/approve', { params: { path: { orgId: gym.id, holdId: asked!.id } }, body: {} }));
  expect(approved.currentPeriodEnd! > subscription.currentPeriodEnd!).toBe(true);
  await phone.page.reload();
  await phone.tab('Membership').click();
  await expect(phone.text('On hold')).toBeVisible();
  await expect(phone.text(/\$49\.99/)).toBeVisible();
  // My bookings is a view of the schedule tab.
  await phone.tab('Schedule').click();
  await phone.tab('My bookings').click();
  await expect(phone.text('Yoga')).toHaveCount(0);

  await phone.page.goto(`/class/${(await gym.addClass(locationId, 'Rowing', inDays(4))).id}`);
  await expect(phone.text('Your membership is on hold')).toBeVisible();
});

test('buy a membership that starts later, at a gym that bills everyone on one day', async ({ open, gym }) => {
  await gym.takePayments();
  await gym.setBilling({ billingDay: 1 });
  await gym.addLocation();
  await gym.addMonthlyPlan('Monthly unlimited', 31_000);
  const phone = await openPhone(open, await gym.addMember());
  await phone.tab('Membership').click();
  await phone.button('Buy Monthly unlimited').click();
  await saveFirstMethod(phone, 'Test card: always succeeds');
  // The first of a month at least ten days ahead: a whole month, whatever today is.
  const first = `${dateIn(40).slice(0, 7)}-01`;
  await phone.field('First day').fill(`${first.slice(0, 7)}-02`);
  await expect(phone.text(/for (2[78]|29|30) days/)).toBeVisible();
  await phone.field('First day').fill(first);
  await expect(phone.button('Pay $310.00')).toBeVisible();
  await loseNextAnswer(phone.page, '/my/orgs/*/subscriptions');
  await phone.button('Pay $310.00').click();
  await expect(phone.text(/Could not reach the server/)).toBeVisible();
  // It was bought; paying for another first day must neither look like that worked nor buy a second one.
  await phone.field('First day').fill(`${first.slice(0, 7)}-02`);
  for (let i = 0; i < 2; i++) {
    const [answer] = await Promise.all([phone.page.waitForResponse((r) => r.url().endsWith('/subscriptions') && r.request().method() === 'POST'), phone.button(/^Pay /).click()]);
    expect(answer.status()).toBe(409);
    await expect(phone.text(/We already received this, with different details/)).toBeVisible();
  }
  await phone.field('First day').fill(first);
  await phone.button('Pay $310.00').click();
  await expect(phone.text('Payment received')).toBeVisible();
  await phone.button('Back to membership').click();
  await expect(phone.text('Starts')).toBeVisible();
});

test('change the plan at the renewal, withdraw that, and change at once instead', async ({ open, gym }) => {
  await gym.takePayments();
  await gym.setBilling({ memberPlanChanges: 'now' });
  const { id: locationId } = await gym.addLocation();
  const basic = await gym.addMonthlyPlan('Basic', 6000);
  await gym.addMonthlyPlan('Coaches only', 1000);
  await gym.addMonthlyPlan('Plus', 12_000, { membersMayChoose: true, classCredits: 8 });
  const mia = await gym.addMember('Mia', 'Member');
  await gym.addCard(mia.personId);
  await gym.sell(mia.personId, basic.id);
  const session = await gym.addClass(locationId, 'Yoga', inDays(3));
  const booking = await gym.reserve(mia, session.id);

  const phone = await openPhone(open, mia);
  await phone.tab('Membership').click();
  await phone.button('Change plan').click();
  await expect(phone.radio(/^Plus/)).toBeChecked();
  await expect(phone.radio(/Coaches only/)).toHaveCount(0);
  await expect(phone.text(/^To pay on /)).toBeVisible();
  await expect(phone.text('From then on it comes with 8 credits a period.')).toBeVisible();
  await phone.button('Change plan').click();
  await expect(phone.text(/^Plus when it renews/)).toBeVisible();
  phone.page.on('dialog', (d) => void d.accept());
  await phone.button('Withdraw change').click();
  await expect(phone.text('Basic stays as it is.')).toBeVisible();

  await phone.button('Change plan').click();
  await phone.radio('Now').click();
  await expect(phone.text(/^Plus does not pay for this booking/)).toBeVisible();
  await expect(phone.button('Change plan and pay $60.00')).toBeDisabled();
  await ok(mia.api.DELETE('/v1/my/orgs/{orgId}/reservations/{reservationId}', { params: { path: { orgId: gym.id, reservationId: booking.id } } }));
  await phone.page.reload();
  await phone.radio('Now').click();
  await expect(phone.text('8 credits are left after the change.')).toBeVisible();
  await expect(phone.radio(/4242/)).toBeChecked();
  await loseNextAnswer(phone.page, '/my/orgs/*/subscriptions/*/plan-switch');
  await phone.button('Change plan and pay $60.00').click();
  await expect(phone.text(/Could not reach the server/)).toBeVisible();
  // Sent again, it does not charge again.
  await phone.button(/^Change plan and pay/).click();
  await expect(phone.text('8 credits remaining')).toBeVisible();
  const invoices = await ok(mia.api.GET('/v1/my/orgs/{orgId}/invoices', { params: { path: { orgId: gym.id } } }));
  expect(invoices.map((i) => i.amount)).toEqual([6000, 6000]);
});

test('a plan change that an earlier try made is not made a second time', async ({ open, gym }) => {
  await gym.takePayments();
  await gym.setBilling({ memberPlanChanges: 'renewal' });
  const basic = await gym.addMonthlyPlan('Basic', 6000);
  await gym.addMonthlyPlan('Plus', 12_000, { membersMayChoose: true });
  const mia = await gym.addMember();
  await gym.addCard(mia.personId);
  await gym.sell(mia.personId, basic.id);
  const phone = await openPhone(open, mia);
  await phone.tab('Membership').click();
  await phone.button('Change plan').click();
  await expect(phone.text(/^To pay on /)).toBeVisible();
  const ids: string[] = [];
  await phone.page.route('**/plan-switch', async (route) => {
    ids.push(route.request().postDataJSON().requestId);
    if (ids.length > 1) return route.continue();
    await route.fulfill({ status: 409, json: { error: { code: 'already_sent', message: 'This was already sent' } } });
  });
  await phone.button('Change plan').click();
  await expect(phone.text('This was already sent')).toBeVisible();
  await phone.button('Change plan').click();
  await expect(phone.text(/^Plus when it renews/)).toBeVisible();
  expect(ids[1]).toBe(ids[0]);
});
