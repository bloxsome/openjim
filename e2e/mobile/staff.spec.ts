import { memberCode } from '@openjim/checkin-code';
import { Gym, ok, PASSWORD, unique } from '../support/gym.ts';
import { openPhone, type Phone } from '../support/phone.ts';
import { addClassWithWorkout, addCoachedClass, askForCover, holdUpToCamera } from '../support/staff.ts';
import { expect, expectNoSidewaysScroll, loseNextAnswer, test } from '../support/test.ts';
import { clockTime, inDays, inMinutes, wallClock, ZONE } from '../support/time.ts';

const openClass = (phone: Phone, name: string) => phone.button(new RegExp(`^${name},`)).click();
const heading = (phone: Phone, name: string | RegExp) => phone.page.getByRole('heading', { name }).filter({ visible: true }).first();

test('a member-only account sees no trace of staff mode', async ({ open, gym }) => {
  const phone = await openPhone(open, await gym.addMember());
  await expect(phone.tab('Schedule')).toBeVisible();
  await phone.tab('Profile').click();
  await expect(phone.button('Sign out')).toBeVisible();
  await expect(phone.page.getByText(/staff/i).filter({ visible: true })).toHaveCount(0);
  await phone.page.goto('/staff');
  await expect(phone.tab('Schedule')).toBeVisible();
  await expect(phone.page).toHaveURL(/\/schedule$/);
});

test('staff at one gym and member at another: choose a side, switch, and find it again next time', async ({ open, gym }) => {
  const other = await Gym.create('Other gym');
  const sam = await gym.addMember('Sam', 'Both');
  await other.addStaff('Front desk', 'Sam Both', sam.email);
  const phone = await openPhone(open, sam);
  await expect(phone.text('How do you want to use the app?')).toBeVisible();
  await phone.button('As staff').click();
  await phone.tab('Account').click();
  await expect(phone.text(other.name)).toBeVisible();
  await phone.page.goto('/');
  await expect(phone.tab('Today')).toBeVisible();
  await phone.tab('Account').click();
  await phone.button('Switch to member mode').click();
  await expect(phone.tab('Schedule')).toBeVisible();
  await phone.page.goto('/');
  await expect(phone.tab('Schedule')).toBeVisible();
  await phone.tab('Profile').click();
  await expect(phone.text(gym.name)).toBeVisible();
  await phone.button('Switch to staff mode').click();
  await expect(phone.tab('Today')).toBeVisible();
});

test('staff of two gyms work at one at a time', async ({ open, gym }) => {
  const other = await Gym.create('Second gym');
  const kim = await gym.addMember('Kim', 'Two');
  await gym.addStaff('Front desk', 'Kim Two', kim.email);
  await other.addStaff('Coach', 'Kim Two', kim.email);
  await other.addClass((await other.addLocation()).id, 'Second gym class', inMinutes(30));
  const phone = await openPhone(open, kim);
  await phone.button('As staff').click();
  await phone.tab('Account').click();
  await phone.radio(new RegExp(other.name)).click();
  await phone.tab('Today').click();
  await expect(phone.button(/^Second gym class,/)).toBeVisible();
  await phone.page.reload();
  await expect(phone.button(/^Second gym class,/)).toBeVisible();
});

test('a coach signs in, sees today’s classes and checks a member in, past a refusal with a reason', async ({ open, gym }) => {
  const { id: locationId } = await gym.addLocation();
  const alex = await gym.addCoach('Alex Coach');
  const session = await addCoachedClass(gym, locationId, 'Lunch HIIT', inMinutes(20), alex.userId);
  await gym.addClass(locationId, 'Yoga Flow', inMinutes(40));
  await gym.addClass(locationId, 'Tomorrow’s class', inDays(1));
  const [bob, cara] = [await gym.addPerson('Bob', 'Signed'), await gym.addPerson('Cara', 'Unsigned')];
  await gym.book(session.id, bob.id);
  const phone = await openPhone(open);
  await phone.field('Email').fill(alex.email);
  await phone.field('Password').fill(PASSWORD);
  await phone.button('Sign in').click();
  await expect(phone.button(/^Lunch HIIT,.*1 of 8 booked/)).toBeVisible();
  await expect(phone.button(/^Yoga Flow,/)).toBeHidden();
  await phone.radio('All classes').click();
  await expect(phone.button(/^Yoga Flow,/)).toBeVisible();
  await expect(phone.button(/^Tomorrow’s class,/)).toBeHidden();
  await expectNoSidewaysScroll(phone.page);

  await openClass(phone, 'Lunch HIIT');
  await expect(phone.text('0 of 1 here')).toBeVisible();
  await expect(phone.text('New here')).toBeVisible();
  await phone.button('Check in Bob Signed to Lunch HIIT').click();
  await expect(phone.text('Bob is checked in to Lunch HIIT.')).toBeVisible();
  await expect(phone.text('1 of 1 here')).toBeVisible();

  await gym.addWaiver('House rules');
  await gym.book(session.id, cara.id);
  await phone.page.reload();
  await expect(phone.text('Not signed: House rules')).toBeVisible();
  await phone.button('Check in Cara Unsigned to Lunch HIIT').click();
  await expect(phone.text('These documents must be signed first: House rules')).toBeVisible();
  await phone.button('Check in anyway').click();
  await phone.field('Reason').fill('ok');
  await expect(phone.button('Check in anyway')).toBeDisabled();
  await phone.field('Reason').fill('Signs after class');
  await phone.button('Check in anyway').click();
  await expect(phone.text(/Cara is checked in to Lunch HIIT\. Worth a word: waiver not signed/)).toBeVisible();
  await expect(phone.text('2 of 2 here')).toBeVisible();
  const [checkin] = await ok(gym.owner.api.GET('/v1/orgs/{orgId}/people/{personId}/checkins', { params: { path: { orgId: gym.id, personId: cara.id } } }));
  expect(checkin).toMatchObject({ overrideReason: 'Signs after class', overriddenByUserId: alex.userId });
});

test('the front desk finds people by name, books them in past a refusal, and checks in to open gym', async ({ open, gym }) => {
  const { id: locationId } = await gym.addLocation();
  await gym.addClass(locationId, 'Lunch HIIT', inMinutes(20), 1);
  const plan = await gym.addMonthlyPlan();
  await gym.addPerson('Dana', 'Walkin');
  const erin = await gym.addPerson('Erin', 'Paying');
  await gym.sell(erin.id, plan.id);
  const phone = await openPhone(open, await gym.addStaff('Front desk'));
  await expect(phone.tab('Today')).toBeVisible();
  await expect(phone.tab('My classes')).toBeHidden();
  await openClass(phone, 'Lunch HIIT');
  await phone.button('Add someone').click();
  await phone.field('Find a person').fill('Dana Walk');
  await phone.button('Book Dana').click();
  await expect(phone.text(/No active membership or class credits cover/)).toBeVisible();
  await phone.button('Book anyway: Dana').click();
  await expect(phone.text('Dana is booked. No credit was taken.')).toBeVisible();
  await expect(phone.text('On the roster')).toBeVisible();
  await phone.field('Find a person').fill('erin');
  await phone.button('Add to waitlist: Erin').click();
  await expect(phone.text('Erin is on the waitlist at #1.')).toBeVisible();
  await phone.page.goBack();
  await expect(phone.text('Waitlist #1')).toBeVisible();
  await phone.page.goBack();

  await phone.tab('Check in').click();
  await phone.field('Find a person').fill('nobody at all');
  await expect(phone.text('Nobody matches “nobody at all”.')).toBeVisible();
  await phone.field('Find a person').fill('erin');
  await phone.button('Open Erin Paying').click();
  await expect(heading(phone, 'Erin Paying')).toBeVisible();
  await phone.button('Check in Erin to open gym').click();
  await expect(phone.text('Erin is checked in to open gym.')).toBeVisible();
  await phone.button('Check in Erin to open gym').click();
  await expect(phone.text('Erin was already checked in to open gym.')).toBeVisible();
  await phone.page.goBack();
  await phone.field('Find a person').fill('dana');
  await phone.button('Open Dana Walkin').click();
  await phone.button('Check in Dana to Lunch HIIT').click();
  await expect(phone.text('Dana is checked in to Lunch HIIT.')).toBeVisible();
});

test('the camera reads the code in a member’s app; a code works once, and an unknown one is refused', async ({ open, gym }) => {
  await gym.addLocation();
  const alice = await gym.addMember('Alice', 'Member');
  const credential = await ok(alice.api.POST('/v1/my/orgs/{orgId}/checkin-code', { params: { path: { orgId: gym.id } } }));
  const code = memberCode(credential, Date.now());
  const page = await open(await gym.addStaff('Front desk'));
  await holdUpToCamera(page, code);
  // Without the browser's own detector, as in Safari and Firefox, the decoder in JavaScript has to find it.
  await page.addInitScript(() => Reflect.deleteProperty(window, 'BarcodeDetector'));
  const phone = await openPhone(() => Promise.resolve(page), undefined, '/staff/check-in');
  await phone.button('Scan with the camera').click();
  await expect(heading(phone, 'Alice Member')).toBeVisible();
  await page.goBack();
  // Still held up: the same code again is refused, and the desk is told why.
  await expect(phone.text(/This code has been used already/)).toBeVisible();
  await phone.button('Turn camera off').click();

  await phone.field('Code or card number').fill('no-such-card');
  await phone.button('Look up').click();
  await expect(phone.page.getByRole('alert').filter({ visible: true })).toBeVisible();
});

test('without leave to use the camera, typing a card number still works', async ({ open, gym }) => {
  await gym.addLocation();
  const bob = await gym.addPerson('Bob', 'Card');
  const value = unique('card');
  await ok(
    gym.owner.api.POST('/v1/orgs/{orgId}/people/{personId}/checkin-credentials', { params: { path: { orgId: gym.id, personId: bob.id } }, body: { kind: 'card_code', value } }),
  );
  const phone = await openPhone(open, await gym.addStaff('Front desk'), '/staff/check-in');
  await phone.button('Scan with the camera').click();
  await expect(phone.text(/may not use the camera|has no camera/)).toBeVisible();
  await phone.field('Code or card number').fill(value);
  await phone.button('Look up').click();
  await expect(heading(phone, 'Bob Card')).toBeVisible();
});

test('a coach takes a colleague’s class; one that was taken meanwhile is said to be gone', async ({ open, gym }) => {
  const { id: locationId } = await gym.addLocation();
  const [alex, blair, casey] = [await gym.addCoach('Alex Away'), await gym.addCoach('Blair Backup'), await gym.addCoach('Casey Quick')];
  const first = await addCoachedClass(gym, locationId, 'Morning Strength', inDays(1), alex.userId);
  const second = await addCoachedClass(gym, locationId, 'Evening Strength', inDays(2), alex.userId);
  await askForCover(gym, alex, first.id, 'Dentist');
  const lost = await askForCover(gym, alex, second.id, 'Still the dentist');
  const phone = await openPhone(open, blair);
  await expect(phone.text('Colleagues are looking for cover for 2 classes.')).toBeVisible();
  await phone.button('Have a look').click();
  await expect(phone.text('For Alex Away: Dentist')).toBeVisible();
  await phone.button('Take Morning Strength').click();
  await expect(phone.text(/Morning Strength is yours: .* Alex Away has been told\./)).toBeVisible();
  await expect(phone.button(/^Morning Strength,/)).toBeVisible();
  await ok(casey.api.POST('/v1/orgs/{orgId}/cover-requests/{coverId}/accept', { params: { path: { orgId: gym.id, coverId: lost.id } } }));
  await phone.button('Take Evening Strength').click();
  await expect(phone.text(/Someone else has already taken Evening Strength/)).toBeVisible();
  await expect(phone.text('Can you cover?')).toBeHidden();
  await expect(phone.button(/^Evening Strength,/)).toBeHidden();
});

test('a coach declines to cover', async ({ open, gym }) => {
  const { id: locationId } = await gym.addLocation();
  const [alex, blair] = [await gym.addCoach('Alex Away'), await gym.addCoach('Blair Backup')];
  const cover = await askForCover(gym, alex, (await addCoachedClass(gym, locationId, 'Morning Strength', inDays(1), alex.userId)).id, 'Dentist');
  const phone = await openPhone(open, blair, '/staff/classes');
  await phone.button('I cannot take Morning Strength').click();
  await expect(phone.text('Can you cover?')).toBeHidden();
  const [seen] = await ok(gym.owner.api.GET('/v1/orgs/{orgId}/cover-requests', { params: { path: { orgId: gym.id } } }));
  expect(seen).toMatchObject({ id: cover.id, status: 'open' });
  expect(seen!.asked).toContainEqual(expect.objectContaining({ userId: blair.userId, answer: 'declined' }));
});

test('a coach enters the results of a class, corrects one, and a lost answer logs nothing twice', async ({ open, gym }) => {
  const { id: locationId } = await gym.addLocation();
  const alex = await gym.addCoach('Alex Coach');
  const session = await addClassWithWorkout(gym, locationId, 'Lunch HIIT', inMinutes(20), alex.userId);
  const [bob, cara] = [await gym.addPerson('Bob', 'Strong'), await gym.addPerson('Cara', 'Quick')];
  await gym.book(session.id, bob.id);
  await gym.book(session.id, cara.id);
  const phone = await openPhone(open, alex);
  await openClass(phone, 'Lunch HIIT');
  await expect(phone.text('Watch the depth.')).toBeVisible();
  await phone.button('Enter results').click();
  await expect(phone.text(/0 of 2 entered/)).toBeVisible();
  await phone.button('Bob Strong, log result').click();
  await expect(phone.text('Bob Strong')).toBeVisible();
  await phone.page.getByLabel(/^Set 1 weight/).filter({ visible: true }).fill('100');
  await loseNextAnswer(phone.page, '/orgs/*/workout-parts/*/results');
  await phone.button('Save result').click();
  await expect(phone.text(/Could not reach the server/)).toBeVisible();
  await phone.button('Save result').click();
  // The first answer was lost, and with it the news about the record; either way there is one result.
  const done = phone.button('Done');
  await expect(done.or(phone.text(/1 of 2 entered/)).first()).toBeVisible();
  if (await done.isVisible()) await done.click();
  await expect(phone.text(/1 of 2 entered/)).toBeVisible();

  await phone.radio('Finisher').click();
  await phone.button('Cara Quick, log result').click();
  await phone.field('Minutes').fill('4');
  await phone.field('Seconds').fill('30');
  await phone.button('Save result').click();
  await expect(phone.text('Choose a level.')).toBeVisible();
  await phone.radio('Scaled').click();
  await phone.button('Save result').click();
  await phone.button(/^Cara Quick, 4:30, change/).click();
  await phone.field('Seconds').fill('15');
  await phone.button('Save result').click();
  await expect(phone.button(/^Cara Quick, 4:15, change/)).toBeVisible();
  await expect(phone.text('Scaled', { exact: true })).toBeVisible();

  const path = { orgId: gym.id };
  const { workout } = await ok(gym.owner.api.GET('/v1/orgs/{orgId}/class-sessions/{sessionId}/workout', { params: { path: { ...path, sessionId: session.id } } }));
  const results = await ok(gym.owner.api.GET('/v1/orgs/{orgId}/workouts/{workoutId}/results', { params: { path: { ...path, workoutId: workout!.id } } }));
  expect(results.map((r) => [r.person.firstName, r.sessionId]).sort()).toEqual([
    ['Bob', session.id],
    ['Cara', session.id],
  ]);
});

test('class times are those of the location, wherever the phone is', async ({ open, gym }) => {
  // Two hours ahead of the browser, so that the time differs and the day does not.
  const hours = Number(ZONE.match(/[+-]\d+$/)?.[0] ?? 0) - 2;
  const zone = hours === 0 ? 'Etc/GMT' : `Etc/GMT${hours > 0 ? '+' : ''}${hours}`;
  const { id: locationId } = await gym.addLocation('Far away', zone);
  const startsAt = inMinutes(30);
  expect(wallClock(startsAt).time).not.toBe(wallClock(startsAt, zone).time);
  await gym.addClass(locationId, 'Lunch HIIT', startsAt);
  const phone = await openPhone(open, await gym.addStaff('Front desk'));
  await expect(phone.button(new RegExp(`^Lunch HIIT, ${clockTime(startsAt, zone)} – `))).toBeVisible();
  await openClass(phone, 'Lunch HIIT');
  await expect(phone.text(new RegExp(`^${clockTime(startsAt, zone)} – .* (GMT|UTC)`))).toBeVisible();
});

test('a role without rights sees the classes and nothing about the people in them', async ({ open, gym }) => {
  const { id: locationId } = await gym.addLocation();
  const session = await gym.addClass(locationId, 'Lunch HIIT', inMinutes(20));
  await gym.book(session.id, (await gym.addPerson('Bob', 'Private')).id);
  await ok(gym.owner.api.POST('/v1/orgs/{orgId}/roles', { params: { path: { orgId: gym.id } }, body: { name: 'Cleaner', permissions: [] } }));
  const phone = await openPhone(open, await gym.addStaff('Cleaner'));
  await openClass(phone, 'Lunch HIIT');
  await expect(phone.text(/1 of 8 spots booked\. Your role does not show you who is booked/)).toBeVisible();
  await expect(phone.text('Bob Private')).toBeHidden();
  await phone.page.goBack();
  await expect(phone.tab('Today')).toBeVisible();
  await expect(phone.tab('Check in')).toBeHidden();
  await expect(phone.tab('People')).toBeHidden();
  await phone.page.goto('/staff/check-in');
  await expect(phone.tab('Today')).toBeVisible();
  await expect(phone.field('Find a person')).toBeHidden();
});

test('someone found by name is checked in to their appointment', async ({ open, gym }) => {
  const { id: locationId } = await gym.addLocation();
  const alex = await gym.addCoach('Alex Coach', locationId);
  const type = await gym.addAppointmentType();
  const bob = await gym.addPerson('Bob', 'Client');
  await gym.bookAppointment({ personId: bob.id, typeId: type.id, coachUserId: alex.userId, locationId, startsAt: inMinutes(20) });
  const phone = await openPhone(open, await gym.addStaff('Front desk', 'Fay Front'));
  await expect(phone.tab('Today')).toBeVisible();
  await phone.page.goto(`/staff/person/${bob.id}`);
  await expect(phone.text('Personal training')).toBeVisible();
  await phone.page.getByRole('button', { name: /^Check .*in.*Personal training/ }).filter({ visible: true }).click();
  await expect(phone.page.getByText(/checked in/i).filter({ visible: true }).first()).toBeVisible();
});

test('someone taken off the staff finds nothing of the gym when the app opens again', async ({ open, gym }) => {
  await gym.addLocation();
  const bob = await gym.addPerson('Bob', 'Private');
  const fay = await gym.addStaff('Front desk', 'Fay Front');
  const phone = await openPhone(open, fay, `/staff/person/${bob.id}`);
  await expect(phone.text('Bob Private')).toBeVisible();
  await ok(gym.owner.api.DELETE('/v1/orgs/{orgId}/members/{userId}', { params: { path: { orgId: gym.id, userId: fay.userId } } }));
  await phone.page.reload();
  await expect(phone.text('You are not in a gym yet')).toBeVisible();
  await expect(phone.page.getByText('Bob Private')).toHaveCount(0);
  expect(await phone.page.evaluate(() => JSON.stringify(localStorage))).not.toContain('Bob');
});
