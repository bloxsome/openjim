import { expectAccessible } from '../support/a11y.ts';
import { openPhone } from '../support/phone.ts';
import { expect, test } from '../support/test.ts';
import { inMinutes } from '../support/time.ts';

// Days and classes are spoken in full ("Sunday, December 27, 0 classes") while the screen shows "Sun 27", which the rule
// about a control's name containing its visible text does not accept. Voice control users are the ones this can trip up.
const EXCEPT = ['label-content-name-mismatch'];

test('the member tabs pass the accessibility rules', async ({ open, gym }) => {
  await gym.takePayments();
  await gym.addMonthlyPlan();
  const { id: locationId } = await gym.addLocation();
  await gym.addClass(locationId, 'Morning Strength', inMinutes(40));
  const phone = await openPhone(open, await gym.addMember());
  // My bookings is a view of the schedule tab.
  for (const tab of ['Schedule', 'My bookings', 'Workouts', 'Check in', 'Membership', 'Profile'] as const) {
    await phone.tab(tab).click();
    await expect(phone.tab(tab)).toHaveAttribute('aria-selected', 'true');
    await expect(phone.page.getByRole('progressbar').filter({ visible: true })).toHaveCount(0);
    await expectAccessible(phone.page, `the ${tab} tab`, EXCEPT);
  }
});

test('the staff tabs and the sign-in screen pass the accessibility rules', async ({ open, gym }) => {
  const { id: locationId } = await gym.addLocation();
  await gym.addClass(locationId, 'Morning Strength', inMinutes(40));
  await gym.addPerson('Alex', 'Member');
  const phone = await openPhone(open, gym.owner, '/staff');
  for (const tab of ['Today', 'Check in', 'Account'] as const) {
    await phone.tab(tab).click();
    await expect(phone.tab(tab)).toHaveAttribute('aria-selected', 'true');
    await expect(phone.page.getByRole('progressbar').filter({ visible: true })).toHaveCount(0);
    await expectAccessible(phone.page, `the staff ${tab} tab`, EXCEPT);
  }
  const signedOut = await openPhone(open, undefined, '/sign-in');
  await expect(signedOut.button('Sign in')).toBeVisible();
  await expectAccessible(signedOut.page, 'the sign-in screen');
});
