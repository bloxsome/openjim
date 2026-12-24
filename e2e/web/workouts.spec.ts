import { ok } from '../support/gym.ts';
import { expect, expectNoSidewaysScroll, test } from '../support/test.ts';
import { inDays, inMinutes, wallClock } from '../support/time.ts';
import { alert, dialog } from '../support/web.ts';

test('write a workout, publish it, log results and see who is ahead', async ({ owner, open, gym }) => {
  await gym.addLocation();
  const [mia, ben] = [await gym.addMember('Mia', 'Member'), await gym.addMember('Ben', 'Barbell')];
  await owner.goto('/workouts/settings');
  await owner.getByRole('button', { name: 'Add a group' }).click();
  await owner.getByLabel('Group 1').fill('Masters 40+');
  await owner.getByLabel('Weights in').selectOption('kg');
  await owner.getByRole('button', { name: 'Save settings' }).click();
  await expect(owner.getByText('Saved.')).toBeVisible();

  await owner.goto('/workouts');
  await owner.getByRole('link', { name: 'New workout' }).click();
  await owner.getByLabel('Title', { exact: true }).fill('Heavy day');
  await owner.getByLabel('Coach notes (optional)').fill('Keep Mia off the rower');
  await owner.getByRole('button', { name: 'Conditioning' }).click();
  await owner.getByRole('button', { name: 'Strength', exact: true }).click();
  const metcon = owner.getByRole('region', { name: /^Part \d: Conditioning/ });
  await metcon.getByLabel('What to do').fill('21-15-9\nThrusters\nPull-ups');
  await metcon.getByLabel('Minutes').fill('10');
  const strength = owner.getByRole('region', { name: /^Part 2/ });
  await strength.getByLabel('Movement (optional)').fill('Back squatt');
  await owner.getByRole('button', { name: 'Save workout' }).click();
  await expect(owner.getByText(/not in your movements/)).toBeVisible();
  await strength.getByLabel('Movement (optional)').fill('Back squat');
  await strength.getByRole('button', { name: 'Add a line' }).click();
  await strength.getByLabel('Sets').fill('3');
  await strength.getByLabel('% of max').fill('75');
  await owner.getByRole('button', { name: 'Move part 2 up' }).click();
  await owner.getByRole('button', { name: 'Save workout' }).click();
  await expect(owner.getByText('Keep Mia off the rower')).toBeVisible();

  const member = await open(mia);
  await member.goto('/member/workouts');
  await expect(member.getByText('No workout for this day')).toBeVisible();
  await owner.getByRole('button', { name: 'Publish' }).click();
  await owner.getByLabel('Now', { exact: true }).check();
  await dialog(owner).getByRole('button', { name: 'Publish' }).click();
  await expect(owner.getByText('Published').first()).toBeVisible();

  await member.reload();
  await expect(member.getByText('21-15-9')).toBeVisible();
  await expect(member.getByText('rower')).toHaveCount(0);
  const squat = member.getByRole('region', { name: 'Back squat' });
  await squat.getByRole('button', { name: 'Log result' }).click();
  await dialog(member).getByRole('button', { name: 'Save result' }).click();
  await expect(dialog(member).getByText(/weight of at least one set/)).toBeVisible();
  await dialog(member).getByLabel('Set 1 weight in kg').fill('102.5');
  await dialog(member).getByRole('button', { name: 'Save result' }).click();
  await expect(member.getByText(/First 5-rep Back squat logged/)).toBeVisible();
  await expect(squat.getByText('102.5 kg × 5', { exact: true })).toBeVisible();
  await expect(squat.getByText(/3 × 5 at 75% · 90 kg/)).toBeVisible();

  const conditioning = member.getByRole('region', { name: 'Conditioning' });
  await conditioning.getByRole('button', { name: 'Log result' }).click();
  await dialog(member).getByLabel('Minutes').fill('4');
  await dialog(member).getByLabel('Seconds').fill('5');
  await dialog(member).getByText('Rx', { exact: true }).click();
  await dialog(member).getByRole('button', { name: 'Save result' }).click();
  await expect(conditioning.getByText('4:05')).toBeVisible();
  await member.setViewportSize({ width: 390, height: 844 });
  await expectNoSidewaysScroll(member);

  await conditioning.getByRole('button', { name: 'Leaderboard' }).click();
  await expect(dialog(member).getByText('Mia M. (you)')).toBeVisible();
  await dialog(member).getByLabel('Group').selectOption({ label: 'Masters 40+' });
  await expect(dialog(member).getByText('No results to show yet')).toBeVisible();
  await member.keyboard.press('Escape');
  const shown = member.getByRole('switch', { name: 'Show me on leaderboards' });
  await shown.click();
  await expect(shown).not.toBeChecked();
  await expect.poll(async () => (await ok(mia.api.GET('/v1/my/orgs/{orgId}/training', { params: { path: { orgId: gym.id } } }))).showOnLeaderboards).toBe(false);
  const other = await open(ben);
  await other.goto('/member/workouts');
  await other.getByRole('region', { name: 'Conditioning' }).getByRole('button', { name: 'Leaderboard' }).click();
  await expect(dialog(other).getByText('No results to show yet')).toBeVisible();
});

test('a coach enters results for the class, and copies the week', async ({ owner, open, gym }) => {
  const { id: locationId } = await gym.addLocation();
  const [program] = await ok(gym.owner.api.GET('/v1/orgs/{orgId}/programs', { params: { path: { orgId: gym.id } } }));
  const session = await ok(
    gym.owner.api.POST('/v1/orgs/{orgId}/class-series', {
      params: { path: { orgId: gym.id } },
      body: {
        locationId, name: 'Evening', weekdays: [0, 1, 2, 3, 4, 5, 6], startTime: wallClock(inMinutes(30)).time, durationMinutes: 60, capacity: 9,
        startsOn: wallClock(new Date()).date, programId: program!.id,
      },
    }),
  ).then(async () => (await gym.sessions(2))[0]!);
  const ben = await gym.addPerson('Ben', 'Barbell');
  await gym.book(session.id, ben.id);
  await gym.addWorkout(wallClock(new Date()).date, 'Row day', [
    { kind: 'conditioning', title: 'Row', description: '2 km', scoring: 'time', timeCapSeconds: 600, repsPerRound: null, prescription: [], movementId: null, benchmarkId: null, levels: [] },
  ]);
  const coach = await open(await gym.addStaff('Coach'));
  await coach.goto(`/schedule/sessions/${session.id}`);
  await expect(coach.getByText(/Workout: Row day/)).toBeVisible();
  await coach.getByRole('button', { name: 'Ben Barbell, Row: log result' }).click();
  await dialog(coach).getByLabel('Time ran out').check();
  await dialog(coach).getByRole('button', { name: 'Save result' }).click();
  await expect(coach.getByText('Time cap').first()).toBeVisible();

  await owner.goto('/workouts');
  await owner.getByRole('button', { name: 'Copy week' }).click();
  await dialog(owner).getByLabel('Weeks to fill').fill('2');
  await dialog(owner).getByRole('button', { name: 'Copy' }).click();
  await expect(dialog(owner).getByText(/2 workouts were added as drafts/)).toBeVisible();
  await dialog(owner).getByRole('button', { name: 'Close' }).last().click();
  await owner.getByRole('button', { name: 'Next week' }).click();
  await expect(owner.getByRole('button', { name: /Publish 1 draft/ })).toBeVisible();
  await owner.goto(`/display/workout?org=${gym.id}&program=${program!.id}`);
  await expect(owner.getByText('2 km')).toBeVisible();
});

test('lifts added by hand make records, percentages and a chart', async ({ open, gym }) => {
  await ok(gym.owner.api.PATCH('/v1/orgs/{orgId}/training-settings', { params: { path: { orgId: gym.id } }, body: { loadUnit: 'kg' } }));
  const page = await open(await gym.addMember('Mia', 'Member'));
  await page.goto('/member/records');
  for (const [days, weight] of [[-90, '92.5'], [-45, '110']] as const) {
    await page.getByRole('button', { name: 'Add a lift' }).click();
    await dialog(page).getByLabel('Movement').selectOption({ label: 'Back squat' });
    await dialog(page).getByLabel('Reps').fill('1');
    await dialog(page).getByLabel('Weight').fill(weight);
    await dialog(page).getByLabel('Date').fill(wallClock(inDays(days)).date);
    await dialog(page).getByRole('button', { name: 'Add lift' }).click();
    await expect(dialog(page)).toHaveCount(0);
  }
  await page.getByRole('button', { name: 'Back squat' }).click();
  await expect(page.getByText('Best weights')).toBeVisible();
  await page.getByLabel('Another percentage').fill('50');
  await expect(page.getByRole('region', { name: 'Percentages' }).getByRole('status')).toHaveText('55 kg');
  await page.getByRole('button', { name: 'Delete' }).first().click();
  await dialog(page).getByRole('button', { name: 'Delete lift' }).click();
  await expect(page.getByText('110 kg')).toHaveCount(0);
});

test('of two people editing one workout, the second is told instead of overwriting the first', async ({ open, gym }) => {
  const [program] = await ok(gym.owner.api.GET('/v1/orgs/{orgId}/programs', { params: { path: { orgId: gym.id } } }));
  const { id } = await ok(
    gym.owner.api.POST('/v1/orgs/{orgId}/workouts', {
      params: { path: { orgId: gym.id } },
      body: { programId: program!.id, date: wallClock(inDays(1)).date, title: 'Heavy day', description: null, coachNotes: null, parts: [] },
    }),
  );
  const [first, second] = [await open(gym.owner), await open(await gym.addStaff('Coach'))];
  for (const page of [first, second]) await page.goto(`/workouts/${id}/edit`);
  await second.getByLabel('Description (optional)').fill('Written meanwhile');
  await first.getByLabel('Title', { exact: true }).fill('Light day');
  await first.getByRole('button', { name: 'Save workout' }).click();
  await expect(first.getByRole('heading', { name: 'Light day' })).toBeVisible();

  await second.getByRole('button', { name: 'Save workout' }).click();
  await expect(alert(second)).toContainText('Someone else has changed this workout');
  await expect(second.getByLabel('Description (optional)')).toHaveValue('Written meanwhile');
  await second.setViewportSize({ width: 390, height: 844 });
  await expectNoSidewaysScroll(second);
  await first.reload();
  await expect(first.getByRole('heading', { name: 'Light day' })).toBeVisible();
});
