import { openPhone, type Phone } from '../support/phone.ts';
import { expect, test } from '../support/test.ts';
import { inDays, inMinutes } from '../support/time.ts';

const openClass = async (phone: Phone, name: string, daysAhead = 0) => {
  await phone.tab('Schedule').click();
  await phone.page.getByRole('tab', { name: /\d class(es)?$/ }).nth(daysAhead).click();
  await phone.button(new RegExp(`^${name},`)).click();
};

test('book a class, see it under My bookings, and check in', async ({ open, gym }) => {
  const { id: locationId } = await gym.addLocation();
  await gym.addClass(locationId, 'Lunch HIIT', inMinutes(10));
  const alice = await gym.addMember('Alice', 'Member');
  await gym.sell(alice.personId, (await gym.addPack('2-class pack', 2)).id);
  const phone = await openPhone(open, alice);
  await openClass(phone, 'Lunch HIIT');
  await phone.button('Book', { exact: true }).click();
  await expect(phone.text('You are booked. See you there!')).toBeVisible();
  await phone.page.goBack();
  await phone.tab('My bookings').click();
  await expect(phone.text('Booked', { exact: true })).toBeVisible();
  await expect(phone.text('No check-ins yet')).toBeVisible();
  await phone.button('Check in to Lunch HIIT').click();
  await expect(phone.text('You are checked in to Lunch HIIT.')).toBeVisible();
  await expect(phone.text('No check-ins yet')).toBeHidden();
  // On the booking and, below it, on the visit.
  await expect(phone.page.getByText('Lunch HIIT', { exact: true }).filter({ visible: true })).toHaveCount(2);
  await phone.tab('Membership').click();
  await expect(phone.text('1 credit remaining')).toBeVisible();
});

test('tomorrow’s class cannot be checked in to yet; canceling it takes it off My bookings', async ({ open, gym }) => {
  const { id: locationId } = await gym.addLocation();
  await gym.addClass(locationId, 'Yoga Flow', inDays(1));
  const alice = await gym.addMember('Alice', 'Member');
  await gym.sell(alice.personId, (await gym.addMonthlyPlan()).id);
  const phone = await openPhone(open, alice);
  phone.page.on('dialog', (d) => void d.accept());
  await openClass(phone, 'Yoga Flow', 1);
  await phone.button('Book', { exact: true }).click();
  await expect(phone.text(/Check-in opens at/)).toBeVisible();
  await expect(phone.button('Check in')).toBeDisabled();
  await phone.button('Cancel booking').click();
  await expect(phone.text('Your booking is canceled.')).toBeVisible();
  await phone.page.goBack();
  await phone.tab('My bookings').click();
  await expect(phone.text('No upcoming bookings')).toBeVisible();
});

test('without a membership, booking leads to the plans', async ({ open, gym }) => {
  const { id: locationId } = await gym.addLocation();
  await gym.addClass(locationId, 'Lunch HIIT', inMinutes(10));
  await gym.addMonthlyPlan('Monthly unlimited', 8900);
  const phone = await openPhone(open, await gym.addMember());
  await openClass(phone, 'Lunch HIIT');
  await expect(phone.text('You need a membership or class pack')).toBeVisible();
  await expect(phone.button('Book', { exact: true })).toBeHidden();
  await phone.button('See plans').click();
  await expect(phone.text('Monthly unlimited')).toBeVisible();
  await expect(phone.text(/\$89\.00 per month/)).toBeVisible();
});

test('a full class offers the waitlist, and a canceled booking moves the next person up', async ({ open, gym }) => {
  const { id: locationId } = await gym.addLocation();
  const session = await gym.addClass(locationId, 'Lunch HIIT', inMinutes(10), 1);
  const first = await gym.addPerson('Alice');
  const { id: reservation } = await gym.book(session.id, first.id);
  const bob = await gym.addMember('Bob', 'Second');
  await gym.sell(bob.personId, (await gym.addMonthlyPlan()).id);
  const phone = await openPhone(open, bob);
  await expect(phone.text('Full — join waitlist')).toBeVisible();
  await openClass(phone, 'Lunch HIIT');
  await phone.button('Join waitlist', { exact: true }).click();
  await expect(phone.text(/You are on the waitlist at #1/)).toBeVisible();
  await gym.cancelBooking(reservation);
  await phone.page.goBack();
  await phone.tab('My bookings').click();
  await expect(phone.text('Booked', { exact: true })).toBeVisible();
  await expect(phone.text('Waitlist #1', { exact: true })).toBeHidden();
});

test('a class opened by its address, and one that no longer exists', async ({ open, gym }) => {
  const { id: locationId } = await gym.addLocation();
  const session = await gym.addClass(locationId, 'Far Future Yoga', inDays(60));
  const alice = await gym.addMember();
  await gym.sell(alice.personId, (await gym.addPack()).id);
  const phone = await openPhone(open, alice, `/class/${session.id}`);
  await expect(phone.page.getByRole('heading', { name: 'Far Future Yoga' })).toBeVisible();
  await expect(phone.button('Book', { exact: true })).toBeVisible();
  await phone.page.goto('/class/00000000-0000-4000-8000-000000000000');
  await expect(phone.text('This class is no longer on the schedule')).toBeVisible();
});
