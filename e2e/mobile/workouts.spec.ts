import { ok, type Gym } from '../support/gym.ts';
import { openPhone, Phone } from '../support/phone.ts';
import { expect, test } from '../support/test.ts';
import { dateIn, inDays } from '../support/time.ts';

/** Today's workout: squats by percentage, then a timed part with levels. */
async function heavyDay(gym: Gym) {
  await gym.addLocation();
  const path = { orgId: gym.id };
  const settings = await ok(gym.owner.api.PATCH('/v1/orgs/{orgId}/training-settings', { params: { path }, body: { loadUnit: 'kg' } }));
  const squat = (await ok(gym.owner.api.GET('/v1/orgs/{orgId}/movements', { params: { path } }))).find((m) => m.name === 'Back squat')!;
  const none = { timeCapSeconds: null, repsPerRound: null, prescription: [], movementId: null, benchmarkId: null, levels: [] };
  await gym.addWorkout(
    dateIn(0),
    'Heavy day',
    [
      { ...none, kind: 'strength', title: 'Back squat', description: null, scoring: 'load', movementId: squat.id, prescription: [{ sets: 3, reps: 5, percent: 75 }] },
      { ...none, kind: 'conditioning', title: 'Metcon', description: '21-15-9', scoring: 'time', levels: settings.levels.map((l) => ({ levelId: l.id, description: null })) },
    ],
    'Only for coaches',
  );
}

test('add a lift, see working weights, log results, and correct one', async ({ open, gym }) => {
  await heavyDay(gym);
  const phone = await openPhone(open, await gym.addMember('Mia', 'Member'), '/workouts');
  await expect(phone.text(/to see your weights here/)).toBeVisible();
  await expect(phone.text('Only for coaches')).toBeHidden();
  await phone.button('My records').click();
  await phone.button('Add a lift').click();
  await phone.field('Movement').fill('back sq');
  await phone.radio('Back squat').click();
  await phone.field('Reps').fill('1');
  await phone.field('Weight (kg)').fill('110');
  await phone.field('Date').fill(dateIn(-30));
  await phone.button('Add lift').click();
  await expect(phone.text('Lift added')).toBeVisible();
  await phone.button('Done').click();
  await expect(phone.text('110 kg')).toBeVisible();
  await phone.page.goBack();
  await expect(phone.text(/3 × 5 at 75% · 82.5 kg/)).toBeVisible();

  await phone.button('Log result, Back squat').click();
  await expect(phone.field('Reps, set 1')).toHaveValue('5');
  await phone.button('Save result').click();
  await expect(phone.text(/weight of at least one set/)).toBeVisible();
  await phone.field('Weight (kg), set 1').fill('102.5');
  await phone.button('Save result').click();
  await expect(phone.text(/First 5-rep Back squat logged/)).toBeVisible();
  await phone.button('Done').click();
  await expect(phone.text('102.5 kg × 5')).toBeVisible();

  await phone.button('Log result, Metcon').click();
  await phone.field('Minutes').fill('4');
  await phone.field('Seconds').fill('5');
  await phone.button('Save result').click();
  await expect(phone.text('Choose a level.')).toBeVisible();
  await phone.radio(/^Rx$/).click();
  await phone.button('Save result').click();
  await expect(phone.text('4:05')).toBeVisible();
  await phone.button('Edit result, Metcon').click();
  await phone.field('Notes (optional)').fill('Unbroken');
  await phone.button('Save result').click();
  await expect(phone.text('Unbroken')).toBeVisible();
  await phone.button('Leaderboard, Metcon').click();
  await expect(phone.text('Mia M. (you)')).toBeVisible();
  await phone.radio('Scaled').click();
  await expect(phone.text('No results to show yet')).toBeVisible();
});

test('another day has no workout, and today is one tap away', async ({ open, gym }) => {
  await heavyDay(gym);
  const phone = await openPhone(open, await gym.addMember(), '/workouts');
  await expect(phone.text('Heavy day')).toBeVisible();
  await phone.button('Previous day').click();
  await expect(phone.text('No workout for this day')).toBeVisible();
  await phone.button('Back to today').click();
  await expect(phone.text('Heavy day')).toBeVisible();
});

test('today is the day at the gym, also on a phone whose clock is a day ahead', async ({ open, gym }) => {
  await heavyDay(gym);
  const page = await open(await gym.addMember());
  await page.clock.setSystemTime(inDays(1));
  await page.goto('/workouts');
  await expect(new Phone(page).text('Heavy day')).toBeVisible();
});
