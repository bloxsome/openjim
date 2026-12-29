import { newEmail } from '../support/gym.ts';
import { linkSentTo } from '../support/outbox.ts';
import { expect, expectNoSidewaysScroll, test } from '../support/test.ts';
import { nextTime, wallClock } from '../support/time.ts';
import { item, PHONE } from '../support/web.ts';

const NEW_YORK = 'America/New_York';
const TOKYO = 'Asia/Tokyo';

test('a browser in Tokyo shows members, guests and staff a New York gym’s classes on their day and time there', async ({ open, gym }) => {
  const { id: locationId } = await gym.addLocation('Main Floor', NEW_YORK);
  await gym.addWaiver();
  const startsAt = nextTime('18:30', NEW_YORK);
  const day = new Intl.DateTimeFormat('en-US', { timeZone: NEW_YORK, weekday: 'short', month: 'short', day: 'numeric' }).format(startsAt);
  const date = `${day}, ${wallClock(startsAt, NEW_YORK).date.slice(0, 4)}`;
  expect(wallClock(startsAt, TOKYO).date).not.toBe(wallClock(startsAt, NEW_YORK).date);
  const session = await gym.addClass(locationId, 'Evening Lift', startsAt);
  await gym.addClass(locationId, 'Evening Row', startsAt);
  const mia = await gym.addMember('Mia', 'Berg');
  await gym.sell(mia.personId, (await gym.addMonthlyPlan()).id);
  await gym.book(session.id, mia.personId);

  const member = await open(mia, TOKYO);
  await member.setViewportSize(PHONE);
  await member.goto('/member');
  await expect(member.getByRole('list', { name: 'My upcoming classes' })).toContainText(new RegExp(`${day}, 6:30 PM E[SD]T`));
  await expect(member.getByRole('list', { name: 'Classes to book' })).toContainText(new RegExp(`${day}, 6:30 PM E[SD]T`));
  await expectNoSidewaysScroll(member);

  // At home the zone goes without saying.
  const atHome = await open(mia, NEW_YORK);
  await atHome.goto('/member');
  for (const list of ['My upcoming classes', 'Classes to book']) {
    const lift = atHome.getByRole('list', { name: list }).getByRole('listitem').filter({ hasText: 'Evening Lift' });
    await expect(lift).toContainText(`${day}, 6:30 PM`);
    await expect(lift).not.toContainText(/E[SD]T/);
  }

  await gym.setLeads({ formEnabled: true, trial: { classes: 1, days: 14, classTypeIds: null } });
  const guest = await open(undefined, TOKYO);
  const email = newEmail('lena');
  await guest.goto(`/join/${gym.slug}/enquire`);
  await guest.getByLabel('First name').fill('Lena');
  await guest.getByLabel('Last name').fill('Lead');
  await guest.getByLabel('Email', { exact: true }).fill(email);
  await guest.getByRole('button', { name: 'Send' }).click();
  await guest.goto(await linkSentTo(email, 'trial'));
  await guest.getByLabel('Your full name').fill('Lena Lead');
  await guest.getByRole('button', { name: 'I agree' }).click();
  await expect(guest.getByRole('heading', { name: date })).toBeVisible();
  await item(guest, 'Evening Lift').getByRole('button', { name: 'Book' }).click();
  await expect(item(guest, 'Evening Lift')).toContainText(new RegExp(`${date}, 6:30 PM E[SD]T`));

  const owner = await open(gym.owner, TOKYO);
  await owner.goto(`/schedule/sessions/${session.id}`);
  await expect(owner.getByText(new RegExp(`${date}, 6:30 PM – 7:30 PM E[SD]T`))).toBeVisible();
});
