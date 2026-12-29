import { openPhone } from '../support/phone.ts';
import { expect, test } from '../support/test.ts';
import { dayName, nextTime, wallClock } from '../support/time.ts';

const NEW_YORK = 'America/New_York';
const TOKYO = 'Asia/Tokyo';

test('a phone in Tokyo shows a New York gym’s classes on their day and time there', async ({ open, gym }) => {
  const { id: locationId } = await gym.addLocation('Main Floor', NEW_YORK);
  const startsAt = nextTime('18:30', NEW_YORK);
  expect(wallClock(startsAt, TOKYO).date).not.toBe(wallClock(startsAt, NEW_YORK).date);
  await gym.addClass(locationId, 'Evening Lift', startsAt);
  const mia = await gym.addMember('Mia', 'Berg');
  await gym.sell(mia.personId, (await gym.addMonthlyPlan()).id);
  const when = /6:30 PM – 7:30 PM E[SD]T/;

  const phone = await openPhone(open, mia, '/', TOKYO);
  // The days, not the two views above them or the tabs below.
  const days = phone.page.getByRole('tab', { name: /\d class(es)?$/ });
  await expect(days.first()).toHaveAccessibleName(new RegExp(`^Today \\d+, ${dayName(new Date(), NEW_YORK)},`));
  await phone.page.getByRole('tab', { name: `${dayName(startsAt, NEW_YORK)}, 1 class` }).click();
  await expect(phone.button(/^Evening Lift,/)).toContainText(when);
  await phone.button(/^Evening Lift,/).click();
  await expect(phone.text(dayName(startsAt, NEW_YORK), { exact: true })).toBeVisible();
  await phone.button('Book', { exact: true }).click();
  await expect(phone.text(/Check-in opens at 6:00 PM E[SD]T, 30 minutes/)).toBeVisible();
  await phone.page.goBack();
  await phone.tab('My bookings').click();
  await expect(phone.button(/^Evening Lift,/)).toContainText(when);

  // At home the zone goes without saying.
  const atHome = await openPhone(open, mia, '/bookings', NEW_YORK);
  await expect(atHome.button(/^Evening Lift,/)).toContainText('6:30 PM – 7:30 PM');
  await expect(atHome.button(/^Evening Lift,/)).not.toContainText(/E[SD]T/);
});
