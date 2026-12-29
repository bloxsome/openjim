import { randomUUID } from 'node:crypto';
import { expectAccessible } from '../support/a11y.ts';
import { ok, PASSWORD, unique } from '../support/gym.ts';
import { Handset } from '../support/handset.ts';
import { openPhone, type Phone } from '../support/phone.ts';
import { addClassWithWorkout, answer, askForCover } from '../support/staff.ts';
import { expect, test } from '../support/test.ts';
import { dateIn, inDays, inMinutes } from '../support/time.ts';

/** Checks the screen on top once `shown`, which only that screen has, is on it: an empty screen breaks no rule. */
async function check(phone: Phone, where: string, shown: string | RegExp): Promise<void> {
  await expect(phone.text(shown)).toBeVisible();
  await expect(phone.page.getByRole('progressbar').filter({ visible: true })).toHaveCount(0);
  await expectAccessible(phone.page, where);
}

async function checkTab(phone: Phone, name: Parameters<Phone['tab']>[0], shown: string | RegExp): Promise<void> {
  await phone.tab(name).click();
  await expect(phone.tab(name)).toHaveAttribute('aria-selected', 'true');
  await check(phone, `the ${name} tab`, shown);
}

for (const colorScheme of ['light', 'dark'] as const) {
  test.describe(`on a ${colorScheme} device`, () => {
    test('the member tabs and the sign-in screens pass the accessibility rules', async ({ open, gym }) => {
      test.setTimeout(120_000);
      await gym.takePayments();
      const plan = await gym.addMonthlyPlan();
      await gym.addWaiver();
      const { id: locationId } = await gym.addLocation();
      const coach = await gym.addCoach('Kim Coach', locationId);
      const type = await gym.addAppointmentType();
      const [booked, full] = [await gym.addClass(locationId, 'Morning Strength', inMinutes(40), 8, coach.userId), await gym.addClass(locationId, 'Yoga Flow', inMinutes(50), 1)];
      await gym.addClass(locationId, 'Rowing', inMinutes(60), 30);
      const mia = await gym.addMember('Mia', 'Member');
      await gym.addFamily(mia.personId);
      await gym.addCard(mia.personId);
      await gym.sell(mia.personId, plan.id);
      await gym.book(booked.id, mia.personId);
      await gym.book(full.id, (await gym.addPerson('Bob')).id);
      await gym.bookAppointment({ personId: mia.personId, typeId: type.id, coachUserId: coach.userId, locationId, startsAt: inDays(2) });

      const phone = await openPhone(open, mia);
      await phone.page.emulateMedia({ colorScheme });
      await check(phone, 'the waiver to sign', 'Sign your waiver');
      await phone.field('Type your full name to sign').fill('Mia Member');
      await phone.button('Sign Liability Waiver').click();
      await expect(phone.button(/^Morning Strength, Booked/)).toBeVisible();
      await checkTab(phone, 'Schedule', 'Rowing');
      await checkTab(phone, 'My bookings', 'Recent check-ins');
      await checkTab(phone, 'Workouts', 'My records');
      await checkTab(phone, 'Check in', /New code in/);
      await checkTab(phone, 'Membership', 'Payment methods');
      await checkTab(phone, 'Profile', /^Signed in as/);

      await phone.tab('Membership').click();
      await phone.button('Cancel membership').click();
      await check(phone, 'the reasons to cancel', 'Moving away');
      await phone.button('Cancel membership').click();
      await check(phone, 'a canceled membership', 'Keep my membership');
      await phone.button(/^Monthly Unlimited, .*Paid$/).click();
      await check(phone, 'an invoice', /^Total$/);

      await phone.page.goto(`/class/${booked.id}`);
      await check(phone, 'a class', 'Morning Strength');
      await phone.page.goto(`/plan/${plan.id}`);
      await check(phone, 'a plan to buy', /ending 4242/);
      await phone.page.goto('/appointment/book');
      await phone.page.getByRole('radiogroup', { name: 'Day' }).getByRole('radio').nth(3).click();
      await phone.radio('9:00 AM').click();
      await check(phone, 'booking a coach', 'Pay with');
      await phone.page.goto('/person');
      await check(phone, 'the people of a family', 'Mia Member (me)');

      await phone.page.goto('/delete-account');
      await check(phone, 'an account that cannot be deleted yet', 'To do first');

      const handset = await Handset.in(phone.page, unique('mia'));
      await gym.setMessaging({ memberMessages: true });
      await phone.page.goto('/messages');
      await phone.field('Message').fill('Can I bring a friend?');
      await phone.button('Send').click();
      await answer(gym, mia.personId, 'Of course');
      await check(phone, 'messages with the gym', 'Of course');
      await answer(gym, mia.personId, 'And their dog');
      await phone.page.goto(`/class/${booked.id}`);
      await check(phone, 'the offer of notifications', 'Do not miss a change');
      await phone.button('Turn on notifications').click();
      await expect(phone.button('Turn on notifications')).toHaveCount(0);
      await phone.page.goto('/profile');
      await expect(phone.page.getByRole('tab', { name: 'Profile, new answer from the gym' })).toBeVisible();
      await expect(phone.text('New answer', { exact: true })).toBeVisible();
      await check(phone, 'the notifications to choose from', 'Changes to bookings');
      await handset.open({ for: gym.owner.userId, org: gym.id, as: 'member', to: 'bookings' });
      await check(phone, 'a notification that cannot be opened', 'This could not be opened');

      const signedOut = await openPhone(open, undefined, '/sign-in');
      await signedOut.page.emulateMedia({ colorScheme });
      await check(signedOut, 'the sign-in screen', 'Forgot password?');
      await signedOut.page.goto('/join');
      await check(signedOut, 'joining a gym', 'Gym code or join link');
    });

    test('workouts, results and records pass the accessibility rules', async ({ open, gym }) => {
      test.setTimeout(120_000);
      const { id: locationId } = await gym.addLocation();
      const coach = await gym.addCoach('Kim Coach');
      const session = await addClassWithWorkout(gym, locationId, 'Lunch HIIT', inMinutes(20), coach.userId);
      const mia = await gym.addMember('Mia', 'Member');
      await gym.book(session.id, mia.personId);
      await gym.book(session.id, (await gym.addPerson('Bob', 'Strong')).id);
      const params = { path: { orgId: gym.id } };
      const squat = (await ok(gym.owner.api.GET('/v1/orgs/{orgId}/movements', { params }))).find((m) => m.name === 'Back squat')!;
      for (const [days, grams] of [[-30, 90_000], [-10, 100_000]] as const) {
        await ok(mia.api.POST('/v1/my/orgs/{orgId}/lifts', { params, body: { requestId: randomUUID(), movementId: squat.id, reps: 3, grams, unit: 'kg', performedOn: dateIn(days) } }));
      }

      const phone = await openPhone(open, mia, '/workouts');
      await phone.page.emulateMedia({ colorScheme });
      await phone.button('Log result, Finisher').click();
      await phone.field('Minutes').fill('4');
      await phone.field('Seconds').fill('30');
      await phone.radio('Scaled').click();
      await check(phone, 'a time to log', 'Save result');
      await phone.button('Save result').click();
      await check(phone, 'a workout with a result', '4:30');
      await phone.button('Leaderboard, Finisher').click();
      await check(phone, 'the leaderboard', 'Mia M. (you)');
      await phone.page.goBack();
      await phone.button('Log result, Back squat').click();
      await check(phone, 'sets to log', 'Add set');
      await phone.page.goto('/records');
      await check(phone, 'the records', 'Estimated 1-rep max');
      await phone.button(/^Back squat/).click();
      await check(phone, 'the history of a lift', 'Every set');
      await phone.page.goto('/records/add');
      await check(phone, 'a lift to add', 'Weight (');

      const staff = await openPhone(open, coach, `/staff/class/${session.id}/results`);
      await staff.page.emulateMedia({ colorScheme });
      await staff.radio('Finisher').click();
      await expect(staff.button(/^Mia Member, Scaled, 4:30/)).toBeVisible();
      await check(staff, 'the results of a class', /1 of 2 entered/);
    });

    test('the staff screens pass the accessibility rules', async ({ open, gym }) => {
      test.setTimeout(120_000);
      const { id: locationId } = await gym.addLocation();
      const [alex, kim] = [await gym.addCoach('Alex Away'), await gym.addCoach('Kim Coach')];
      const session = await gym.addClass(locationId, 'Morning Strength', inMinutes(40), 1, kim.userId);
      await gym.addClass(locationId, 'Yoga Flow', inMinutes(50), 30, kim.userId);
      const covered = await gym.addClass(locationId, 'Evening Strength', inDays(1), 8, alex.userId);
      await askForCover(gym, alex, covered.id, 'Dentist');
      const bob = await gym.addPerson('Bob', 'Member');
      await gym.book(session.id, bob.id);
      await gym.addWaiver();

      const owner = await openPhone(open, gym.owner, '/staff');
      await owner.page.emulateMedia({ colorScheme });
      await expect(owner.button(/^Morning Strength, .*Full/)).toBeVisible();
      await checkTab(owner, 'Today', 'Yoga Flow');
      await checkTab(owner, 'Check in', 'Find a person');
      await checkTab(owner, 'Account', 'Sign out');
      await owner.page.goto(`/staff/person/${bob.id}`);
      await check(owner, 'a person at the front desk', 'Open gym');
      await owner.page.goto(`/staff/class/${session.id}`);
      await owner.button('Check in Bob Member to Morning Strength').click();
      await check(owner, 'a roster with a refusal', /must be signed first/);
      await owner.page.goto(`/staff/class/${session.id}/add`);
      await owner.field('Find a person').fill('Bob');
      await check(owner, 'someone to add to a class', 'On the roster');

      await gym.setMessaging({ memberMessages: true });
      const mia = await gym.addMember('Mia', 'Member');
      await ok(mia.api.POST('/v1/my/orgs/{orgId}/conversation/messages', { params: { path: { orgId: gym.id } }, body: { requestId: randomUUID(), body: 'Did I leave my shoes?' } }));
      await answer(gym, mia.personId, 'Yes, at the desk');
      const [conversation] = await ok(gym.owner.api.GET('/v1/orgs/{orgId}/conversations', { params: { path: { orgId: gym.id } } }));
      await owner.page.goto(`/staff/conversation/${conversation!.id}`);
      await check(owner, 'a conversation', 'Yes, at the desk');

      const coach = await openPhone(open, kim, '/staff');
      await coach.page.emulateMedia({ colorScheme });
      await coach.tab('My classes').click();
      await check(coach, 'the classes of a coach', 'Can you cover?');
      await coach.page.goto('/delete-account');
      await check(coach, 'deleting an account', 'Password');
      await coach.field('Password').fill(PASSWORD);
      await coach.button('Delete my account').click();
      await check(coach, 'a deleted account', 'Your account is deleted');
    });
  });
}

test('the app follows the device’s setting while it is open, and a check-in code stays dark on white', async ({ open, gym }) => {
  await gym.addLocation();
  const phone = await openPhone(open, await gym.addMember(), '/check-in');
  const code = phone.page.getByRole('img', { name: 'Your check-in code' });
  await expect(code).toBeVisible();
  const behind = (of = phone.page.locator('body')) => of.evaluate((element) => getComputedStyle(element).backgroundColor);
  for (const [colorScheme, background] of [['light', 'rgb(247, 247, 248)'], ['dark', 'rgb(14, 14, 16)'], ['light', 'rgb(247, 247, 248)']] as const) {
    await phone.page.emulateMedia({ colorScheme });
    await expect.poll(() => behind()).toBe(background);
    expect(await behind(code)).toBe('rgb(255, 255, 255)');
    expect(await behind(code.locator('div div').first())).toBe('rgb(0, 0, 0)');
  }
});
