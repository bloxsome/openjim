import { openPhone } from '../support/phone.ts';
import { expect, test } from '../support/test.ts';
import { inDays, wallClock } from '../support/time.ts';

test('book with a chosen coach, see it beside the classes, change the time and cancel', async ({ open, gym }) => {
  await gym.takePayments();
  const { id: locationId } = await gym.addLocation();
  await gym.addCoach('Kim Coach', locationId);
  await gym.addCoach('Robin Coach', locationId);
  await gym.addAppointmentType();
  const session = await gym.addClass(locationId, 'Yoga Flow', inDays(1));
  const alice = await gym.addMember('Alice', 'Member');
  await gym.book(session.id, alice.personId);
  const phone = await openPhone(open, alice);
  phone.page.on('dialog', (d) => void d.accept());

  await phone.button('Book with a coach').click();
  await phone.radio('Robin Coach').click();
  await phone.page.getByRole('radiogroup', { name: 'Day' }).getByRole('radio').nth(3).click();
  await phone.radio('9:00 AM').click();
  await phone.button('Add payment method').click();
  await phone.saveTestMethod('Test card: always succeeds');
  await phone.button('Book and pay $60.00').click();
  await expect(phone.text('You are booked')).toBeVisible();
  await expect(phone.text(/Personal training with Robin Coach/)).toBeVisible();

  await phone.button('See my bookings').click();
  await expect(phone.text('Yoga Flow')).toBeVisible();
  await expect(phone.text('With Robin Coach, Main Floor')).toBeVisible();
  await expect(phone.text('Paid', { exact: true })).toBeVisible();

  await phone.button('Change the time of Personal training').click();
  await phone.radio('3:00 PM').click();
  await phone.button('Change to this time').click();
  await expect(phone.text('Your new time')).toBeVisible();
  await phone.button('See my bookings').click();
  await expect(phone.text(/3:00 PM – 4:00 PM/)).toBeVisible();

  await phone.button('Cancel Personal training').click();
  await expect(phone.text('Your Personal training is canceled.')).toBeVisible();
  await expect(phone.text('With Robin Coach, Main Floor')).toBeHidden();
  await expect(phone.text('Yoga Flow')).toBeVisible();
});

test('see that an appointment repeats, and cancel one of the dates', async ({ open, gym }) => {
  const { id: locationId } = await gym.addLocation();
  const kim = await gym.addCoach('Kim Coach', locationId);
  const type = await gym.addAppointmentType();
  const alice = await gym.addMember('Alice', 'Member');
  const dates = [3, 10].map((days) => ({ date: wallClock(inDays(days)).date, time: '09:00' }));
  await gym.repeatAppointment({ personId: alice.personId, typeId: type.id, coachUserId: kim.userId, locationId }, dates);
  const phone = await openPhone(open, alice);
  phone.page.on('dialog', (d) => void d.accept());
  await phone.tab('My bookings').click();
  const repeats = phone.page.getByText('Repeats every week').filter({ visible: true });
  await expect(repeats).toHaveCount(2);
  await phone.button('Cancel Personal training').first().click();
  await expect(phone.text('Your Personal training is canceled.')).toBeVisible();
  await expect(repeats).toHaveCount(1);
});
