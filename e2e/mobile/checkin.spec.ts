import { ok, PASSWORD } from '../support/gym.ts';
import { openPhone } from '../support/phone.ts';
import { expect, test } from '../support/test.ts';
import { inMinutes } from '../support/time.ts';

test('the member’s code goes on without a connection, and ends when staff revoke the phone', async ({ open, gym }) => {
  await gym.addLocation();
  const mia = await gym.addMember('Mia', 'Berg');
  const phone = await openPhone(open, mia);
  await phone.tab('Check in').click();
  await expect(phone.text(/New code in/)).toBeVisible();

  // The app itself is on the phone; only the server is out of reach.
  await phone.page.context().route('**/v1/**', (route) => route.abort());
  await phone.page.reload();
  await expect(phone.text(/New code in/)).toBeVisible();
  await expect(phone.text(/Could not reach the server/)).toBeVisible();
  await phone.page.context().unroute('**/v1/**');

  const path = { orgId: gym.id };
  const held = await ok(gym.owner.api.GET('/v1/orgs/{orgId}/people/{personId}/checkin-credentials', { params: { path: { ...path, personId: mia.personId } } }));
  const device = held.find((c) => c.kind === 'qr')!;
  await ok(gym.owner.api.DELETE('/v1/orgs/{orgId}/checkin-credentials/{credentialId}', { params: { path: { ...path, credentialId: device.id } } }));
  await phone.page.reload();
  await expect(phone.page.getByRole('alert').filter({ visible: true }).first()).toBeVisible();
  await expect(phone.text(/New code in/)).toBeHidden();
});

test('the next person to sign in on a phone never gets the code of the one before', async ({ open, gym }) => {
  const [mia, ben] = [await gym.addMember('Mia', 'Berg'), await gym.addMember('Ben', 'Barbell')];
  const phone = await openPhone(open, mia, '/check-in');
  await expect(phone.text(/New code in/)).toBeVisible();
  const kept = () => phone.page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('openjim.checkin')));
  await expect.poll(kept).toHaveLength(1);

  // Her session ends without the app being asked, as when she chooses a new password elsewhere.
  await mia.api.POST('/v1/auth/logout');
  await phone.page.reload();
  await expect(phone.text('Sign in to book classes')).toBeVisible();
  expect(await kept()).toEqual([]);

  // Even one that was left behind is not shown to someone else.
  await phone.page.evaluate((key) => localStorage.setItem(key, JSON.stringify({ id: crypto.randomUUID(), secret: '00'.repeat(32), ahead: 0 })), `openjim.checkin.${gym.id}`);
  await phone.page.route('**/checkin-code', (route) => route.abort());
  await phone.field('Email').fill(ben.email);
  await phone.field('Password').fill(PASSWORD);
  await phone.button('Sign in').click();
  await phone.tab('Check in').click();
  await expect(phone.text(/Could not reach the server/)).toBeVisible();
  await expect(phone.text(/New code in/)).toBeHidden();
});

test('an unsigned waiver holds back the code only where the gym refuses check-in without it', async ({ open, gym }) => {
  await gym.addWaiver();
  const mia = await gym.addMember('Mia', 'Berg');
  const phone = await openPhone(open, mia);
  await expect(phone.text('Sign your waiver')).toBeVisible();
  await expect(phone.button('Sign Liability Waiver')).toBeVisible();
  await expect(phone.button('Show my check-in code')).toBeHidden();

  await gym.setCheckin({ waiverPolicy: 'warn' });
  await phone.page.reload();
  await phone.button('Show my check-in code').click();
  await expect(phone.text(/New code in/)).toBeVisible();
  await phone.button('Back to the waiver').click();
  await expect(phone.text('Sign your waiver')).toBeVisible();
});

test('the gym asks for the code on its poster, and can turn off check-in from phones', async ({ open, gym }) => {
  const { id: locationId } = await gym.addLocation();
  const mia = await gym.addMember('Mia', 'Berg');
  await gym.sell(mia.personId, (await gym.addMonthlyPlan()).id);
  for (const [name, minutes] of [['Rowing', 18], ['Spin', 20]] as const) await gym.book((await gym.addClass(locationId, name, inMinutes(minutes))).id, mia.personId);
  await gym.setCheckin({ appCheckin: 'gym_code' });
  const { code } = await ok(gym.owner.api.GET('/v1/orgs/{orgId}/locations/{locationId}/gym-code', { params: { path: { orgId: gym.id, locationId } } }));

  const phone = await openPhone(open, mia, '/bookings');
  await phone.button('Check in to Rowing').click();
  await phone.field('Check-in code').fill('NOPE');
  await phone.page.getByRole('button', { name: 'Check in to Rowing' }).filter({ visible: true }).last().click();
  await expect(phone.text(/not the check-in code/)).toBeVisible();
  await phone.field('Check-in code').fill(code);
  await phone.page.getByRole('button', { name: 'Check in to Rowing' }).filter({ visible: true }).last().click();
  await expect(phone.text('You are checked in to Rowing.')).toBeVisible();

  // The link behind the poster's QR code.
  await phone.page.goto(`/check-in-code?code=${code}`);
  await expect(phone.field('Check-in code')).toHaveValue(code);
  await phone.button('Check in to Spin').click();
  await expect(phone.text('You are checked in to Spin.')).toBeVisible();

  // Someone who is signed out signs in first, and their code is still there.
  await gym.book((await gym.addClass(locationId, 'Yoga', inMinutes(19))).id, mia.personId);
  const signedOut = await openPhone(open, undefined, `/check-in-code?code=${code}`);
  await signedOut.field('Email').fill(mia.email);
  await signedOut.field('Password').fill(PASSWORD);
  await signedOut.button('Sign in').click();
  await expect(signedOut.field('Check-in code')).toHaveValue(code);

  await gym.setCheckin({ appCheckin: 'off' });
  await phone.page.goto('/check-in');
  await expect(phone.text(/New code in/)).toBeVisible();
  await expect(phone.text('Check in on this phone')).toBeHidden();
});
