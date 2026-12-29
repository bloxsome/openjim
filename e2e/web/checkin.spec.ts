import { ok, PASSWORD, type Gym } from '../support/gym.ts';
import { expect, expectNoSidewaysScroll, test } from '../support/test.ts';
import { inMinutes } from '../support/time.ts';
import { alert, dialog, item, PHONE, scan } from '../support/web.ts';

const joined = async (gym: Gym, first: string, last: string) => {
  const member = await gym.addMember(first, last);
  await gym.sell(member.personId, (await gym.addMonthlyPlan(`Plan of ${first}`)).id);
  return member;
};

test('a kiosk is set up, checks people in, tells strangers little, and stops when removed', async ({ owner, open, gym, problems }) => {
  const { id: locationId } = await gym.addLocation();
  const wod = await gym.addClass(locationId, 'Morning WOD', inMinutes(12));
  await gym.addClass(locationId, 'Yoga flow', inMinutes(20));
  const ana = await joined(gym, 'Ana', 'Lopez');
  await ok(gym.owner.api.PATCH('/v1/orgs/{orgId}/people/{personId}', { params: { path: { orgId: gym.id, personId: ana.personId } }, body: { phone: '+1 555 010 4321' } }));
  const ben = await gym.addPerson('Ben', 'Okafor');
  await gym.book(wod.id, ana.personId);
  const [card, stranger] = [await gym.addCheckinCard(ana.personId), await gym.addCheckinCard(ben.id)];

  await owner.goto('/settings');
  await owner.getByLabel('Kiosk name').fill('Front door');
  await owner.getByRole('button', { name: 'Add kiosk' }).click();
  const pairing = (await dialog(owner).getByTestId('pairing-code').innerText()).trim();
  await dialog(owner).getByRole('button', { name: 'Done' }).click();
  await expect(owner.getByRole('list', { name: 'Kiosks' }).getByText('Not paired yet')).toBeVisible();

  await gym.setBrandColor('#0f766e');
  const kiosk = await open();
  const idle = kiosk.getByRole('heading', { name: 'Scan to check in' });
  await kiosk.goto('/kiosk');
  await kiosk.getByLabel('Pairing code').fill('WRNG-0000');
  await kiosk.getByRole('button', { name: 'Pair this device' }).click();
  await expect(alert(kiosk)).toBeVisible();
  await kiosk.getByLabel('Pairing code').fill(pairing);
  await kiosk.getByRole('button', { name: 'Pair this device' }).click();
  await expect(idle).toBeVisible();
  await expect(kiosk.locator('main > header span').first()).toHaveCSS('background-color', 'rgb(15, 118, 110)');

  // Their one booked class needs no choosing.
  await scan(kiosk, card);
  await expect(kiosk.getByRole('heading', { name: 'Checked in, Ana' })).toBeVisible();
  await expect(kiosk.getByText('Morning WOD')).toBeVisible();
  await expect(idle).toBeVisible();
  await expect(kiosk.getByText('Ana')).toHaveCount(0);

  await scan(kiosk, stranger);
  await kiosk.getByRole('button', { name: /Yoga flow/ }).click();
  await expect(kiosk.getByText('Please see the front desk')).toBeVisible();
  await expect(kiosk.getByText(/membership|credit|Okafor/i)).toHaveCount(0);
  await expect(idle).toBeVisible({ timeout: 15_000 });

  await kiosk.getByRole('button', { name: 'Check in with my name' }).click();
  await kiosk.getByLabel('First and last name').fill('Ana Lopez');
  await kiosk.getByLabel(/Last 4 digits/).fill('4321');
  await kiosk.getByRole('button', { name: 'Find me' }).click();
  await kiosk.getByRole('button', { name: 'Open gym' }).click();
  await expect(kiosk.getByRole('heading', { name: 'Checked in, Ana' })).toBeVisible();
  await expect(idle).toBeVisible();

  problems.allow(/ERR_INTERNET_DISCONNECTED|Failed to fetch/);
  await kiosk.context().setOffline(true);
  await scan(kiosk, card);
  await expect(kiosk.getByRole('heading', { name: 'No connection' })).toBeVisible({ timeout: 20_000 });
  await kiosk.context().setOffline(false);
  await expect(idle).toBeVisible({ timeout: 20_000 });

  const [device] = await ok(gym.owner.api.GET('/v1/orgs/{orgId}/kiosks', { params: { path: { orgId: gym.id } } }));
  await ok(gym.owner.api.DELETE('/v1/orgs/{orgId}/kiosks/{kioskId}', { params: { path: { orgId: gym.id, kioskId: device!.id } } }));
  await scan(kiosk, card);
  await expect(kiosk.getByRole('heading', { name: 'Set up this kiosk' })).toBeVisible();
});

test('the kiosk checks someone in to their appointment', async ({ owner, open, gym }) => {
  const { id: locationId } = await gym.addLocation();
  const kim = await gym.addCoach('Kim Coach', locationId);
  const type = await gym.addAppointmentType();
  const ana = await joined(gym, 'Ana', 'Lopez');
  await gym.bookAppointment({ personId: ana.personId, typeId: type.id, coachUserId: kim.userId, locationId, startsAt: inMinutes(15) });
  const card = await gym.addCheckinCard(ana.personId);
  const { pairingCode } = await ok(gym.owner.api.POST('/v1/orgs/{orgId}/kiosks', { params: { path: { orgId: gym.id } }, body: { locationId, name: 'Front door' } }));

  const kiosk = await open();
  await kiosk.goto('/kiosk');
  await kiosk.getByLabel('Pairing code').fill(pairingCode!);
  await kiosk.getByRole('button', { name: 'Pair this device' }).click();
  await expect(kiosk.getByRole('heading', { name: 'Scan to check in' })).toBeVisible();
  await scan(kiosk, card);
  await expect(kiosk.getByRole('heading', { name: 'Checked in, Ana' })).toBeVisible();
  await expect(kiosk.getByText('Personal training')).toBeVisible();

  await owner.goto(`/people/${ana.personId}?tab=appointments`);
  await expect(item(owner, 'Personal training')).toContainText('Came');
});

test('the front desk scans a card, is refused, and overrides with a reason that stays on record', async ({ open, gym }) => {
  await gym.addLocation();
  const ben = await gym.addPerson('Ben', 'Okafor');
  const card = await gym.addCheckinCard(ben.id);
  const desk = await open(await gym.addStaff('Front desk'));
  await desk.goto('/front-desk');
  await expect(desk.getByLabel('Find a person')).toBeVisible();
  await scan(desk, card);
  await expect(desk.getByRole('heading', { name: 'Ben Okafor' })).toBeVisible();
  const openGym = desk.getByRole('list', { name: 'Check in to' }).getByRole('listitem').filter({ hasText: 'Open gym' });
  await openGym.getByRole('button', { name: 'Check in' }).click();
  await expect(openGym.getByRole('alert')).toBeVisible();
  await openGym.getByRole('button', { name: 'Check in anyway' }).click();
  await dialog(desk).getByLabel('Reason').fill('Trial visit');
  await dialog(desk).getByRole('button', { name: 'Check in anyway' }).click();
  await expect(desk.getByText(/Ben is checked in to open gym/)).toBeVisible();

  await desk.goto(`/people/${ben.id}`);
  await desk.getByRole('tab', { name: 'Check-ins' }).click();
  await expect(desk.getByText('Trial visit')).toBeVisible();
  await desk.getByRole('button', { name: 'Add a card or tag' }).click();
  await dialog(desk).getByLabel('Kind').selectOption('nfc');
  await dialog(desk).getByLabel('Label (optional)').fill('Blue fob');
  await dialog(desk).getByLabel('Number').click();
  await scan(desk, '04A22B9C');
  await expect(dialog(desk)).toHaveCount(0);
  const tag = desk.getByRole('list', { name: 'Cards, tags and devices' }).getByRole('listitem').filter({ hasText: 'Blue fob' });
  await tag.getByRole('button', { name: 'Revoke' }).click();
  await dialog(desk).getByRole('button', { name: 'Revoke' }).click();
  await expect(tag.getByText('Revoked')).toBeVisible();
});

test('a member scans the poster, signs in and checks in; the member page asks for the gym’s code', async ({ owner, open, gym }) => {
  const { id: locationId } = await gym.addLocation();
  const finn = await joined(gym, 'Finn', 'Berg');
  for (const [name, minutes] of [['Spin', 15], ['Rowing', 18]] as const) await gym.book((await gym.addClass(locationId, name, inMinutes(minutes))).id, finn.personId);
  await gym.setCheckin({ appCheckin: 'gym_code' });
  await owner.goto('/settings');
  await owner.getByRole('link', { name: 'Open poster' }).click();
  const poster = (await owner.getByTestId('poster-code').innerText()).replace(/\s/g, '');

  const phone = await open();
  await phone.setViewportSize(PHONE);
  await phone.goto(`/check-in#${poster}`);
  await phone.getByLabel('Email').fill(finn.email);
  await phone.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await phone.getByRole('button', { name: 'Sign in' }).click();
  await item(phone, 'Spin').getByRole('button', { name: 'Check in' }).click();
  await expect(item(phone, 'Spin').getByText('Checked in')).toBeVisible();
  // To the gym's own build of the app: playwright.config.ts gives it this scheme.
  await expect(phone.getByRole('link', { name: 'Open in the app' })).toHaveAttribute('href', `irontemple://check-in-code?code=${poster}`);

  await phone.goto('/member');
  await phone.getByRole('button', { name: 'Show code' }).click();
  await expect(phone.getByRole('img', { name: 'Your check-in code' })).toBeVisible();
  const rowing = phone.getByRole('list', { name: 'My upcoming classes' }).getByRole('listitem').filter({ hasText: 'Rowing' });
  await rowing.getByRole('button', { name: 'Check in' }).click();
  const code = phone.getByRole('textbox', { name: 'Check-in code' });
  await code.fill('WRONGCODE1');
  await dialog(phone).getByRole('button', { name: 'Check in' }).click();
  await expect(alert(dialog(phone))).toBeVisible();
  await expectNoSidewaysScroll(phone);
  await code.fill(poster.toLowerCase());
  await dialog(phone).getByRole('button', { name: 'Check in' }).click();
  await expect(rowing.getByText('Checked in')).toBeVisible();
});
