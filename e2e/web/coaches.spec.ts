import { ok } from '../support/gym.ts';
import { expectSent } from '../support/outbox.ts';
import { expect, expectNoSidewaysScroll, loseNextAnswer, test } from '../support/test.ts';
import { inDays, wallClock } from '../support/time.ts';
import { alert, dialog } from '../support/web.ts';

const day = (n: number) => wallClock(inDays(n)).date;

test('the owner sets up a coach, sees which class needs one and assigns against a warning', async ({ owner, gym }) => {
  const { id: locationId } = await gym.addLocation('Main Street');
  await gym.addStaff('Coach', 'Ann Archer');
  await owner.goto('/coaches');
  await owner.getByRole('button', { name: 'Add a coach' }).click();
  await owner.getByLabel('Staff member').selectOption({ label: 'Ann Archer' });
  await owner.getByRole('button', { name: 'Add coach' }).click();
  await owner.waitForURL(/\/coaches\/[0-9a-f-]{36}/);
  await owner.getByLabel('About (optional)').fill('Ten years of yoga.');
  await owner.getByRole('button', { name: 'Save profile' }).click();
  await expect(owner.getByText('Profile saved.')).toBeVisible();
  await owner.getByRole('button', { name: 'Add a qualification' }).click();
  await owner.getByLabel('Name', { exact: true }).fill('First aid');
  await owner.getByLabel('Valid until (optional)').fill(day(1));
  await owner.getByRole('button', { name: 'Save qualifications' }).click();
  await expect(owner.getByText('Qualifications saved.')).toBeVisible();
  await owner.getByRole('button', { name: 'Add a rate' }).click();
  await owner.getByLabel('Amount').fill('45.50');
  await owner.getByLabel('Paid').selectOption('hour');
  await owner.getByLabel('From', { exact: true }).fill(day(-60));
  await owner.getByRole('button', { name: 'Add rate' }).click();
  await expect(owner.getByRole('cell', { name: '$45.50 per hour' })).toBeVisible();
  await owner.getByRole('button', { name: 'Change Monday at Main Street' }).click();
  await owner.getByLabel('From', { exact: true }).fill('06:00');
  await owner.getByLabel('To', { exact: true }).fill('20:00');
  await owner.getByLabel('Use these hours from Monday to Friday').check();
  await owner.getByRole('button', { name: 'Save hours' }).click();
  await expect(owner.getByText('6:00 AM to 8:00 PM')).toHaveCount(5);

  await gym.addClass(locationId, 'Open workshop', inDays(3));
  await owner.goto('/');
  await owner.getByRole('list', { name: 'Classes that need a coach' }).getByRole('link', { name: 'Open workshop' }).click();
  await owner.getByRole('button', { name: 'Choose a coach' }).click();
  await expect(owner.locator('optgroup[label="Something speaks against it"] option', { hasText: 'Ann Archer' })).toBeAttached();
  await owner.getByLabel('Coach', { exact: true }).selectOption({ label: 'Ann Archer' });
  await owner.getByLabel('Assign anyway').check();
  await owner.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(owner.getByText('Changed one class.')).toBeVisible();
  await expect(owner.getByText(/First aid is only valid until/)).toBeVisible();
});

test('a coach asks for cover on a phone; the first colleague to accept gets the class', async ({ open, gym }) => {
  const { id: locationId } = await gym.addLocation();
  const [ann, ben, cat] = [await gym.addCoach('Ann Archer'), await gym.addCoach('Ben Brook'), await gym.addCoach('Cat Cole')];
  await gym.addDaily(locationId, 'Yoga', { coachUserId: ann.userId });
  const [first] = await gym.sessions();
  await gym.addWaiver();
  await gym.book(first!.id, (await gym.addPerson('Noah', 'Nash-Featherstonehaugh')).id);

  const phone = async (who: typeof ann, path: string) => {
    const page = await open(who);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(path);
    return page;
  };
  const a = await phone(ann, '/coaching');
  await a.getByRole('link', { name: /Yoga/ }).first().click();
  await expect(a.getByText('Not signed: Liability Waiver')).toBeVisible();
  await expect(a.getByText('New here')).toBeVisible();
  await expectNoSidewaysScroll(a);
  await a.getByRole('button', { name: 'Ask for cover' }).click();
  await a.getByLabel('Note to colleagues (optional)').fill('My sister is getting married');
  await dialog(a).getByRole('button', { name: 'Ask for cover' }).click();
  await expect(a.getByText(/Your colleagues have been asked/)).toBeVisible();

  const [b, c] = [await phone(ben, '/coaching?tab=cover'), await phone(cat, '/coaching?tab=cover')];
  await expect(c.getByRole('button', { name: 'Take this class' })).toBeVisible();
  await b.getByRole('button', { name: 'Take this class' }).click();
  await expect(b.getByText(/Yoga is yours/)).toBeVisible();
  await c.getByRole('button', { name: 'Take this class' }).click();
  await expect(c.getByText(/Someone else has already taken Yoga/)).toBeVisible();
  await a.goto('/coaching?tab=cover');
  await expect(a.getByText('Ben Brook is taking it.')).toBeVisible();
  await expectSent(ann.email, 'Ben Brook is covering Yoga');

  // The roster has moved to the substitute.
  await b.goto(`/coaching/classes/${first!.id}`);
  await expect(b.getByText('Noah Nash-Featherstonehaugh')).toBeVisible();
});

test('time off is asked for, approved with cover, and the calendar address stops when turned off', async ({ owner, open, gym }) => {
  const { id: locationId } = await gym.addLocation();
  const ann = await gym.addCoach('Ann Archer');
  await gym.addCoach('Ben Brook');
  await gym.addDaily(locationId, 'Yoga', { coachUserId: ann.userId });
  const a = await open(ann);
  await a.goto('/coaching');
  await a.getByRole('tab', { name: 'Hours and time off' }).click();
  await a.getByRole('button', { name: 'Ask for time off' }).click();
  await a.getByLabel('First day').fill(day(4));
  await a.getByLabel('Last day').fill(day(5));
  await a.getByRole('button', { name: 'Send request' }).click();
  await expect(a.getByText('Waiting for an answer')).toBeVisible();

  await owner.goto('/');
  await owner.getByRole('link', { name: 'Review' }).click();
  await owner.getByRole('button', { name: 'Answer' }).click();
  await dialog(owner).getByRole('button', { name: 'Approve' }).click();
  await expect(owner.getByText('Looking for cover')).toHaveCount(2);

  await a.getByRole('tab', { name: 'Profile and calendar' }).click();
  await a.getByRole('button', { name: 'Make a calendar address' }).click();
  const feed = (await a.getByTestId('feed-url').innerText()).trim();
  expect(await (await fetch(feed)).text()).toContain('SUMMARY:Yoga');
  await a.getByRole('button', { name: 'Turn off' }).click();
  await dialog(a).getByRole('button', { name: 'Turn off' }).click();
  await expect(a.getByRole('button', { name: 'Make a calendar address' })).toBeVisible();
  expect((await fetch(feed)).status).toBe(404);
});

test('a pay period is corrected, closed and exported, and coaches cannot open it', async ({ owner, open, gym }) => {
  const ann = await gym.addCoach('Ann Archer');
  await owner.goto('/coaches?tab=pay');
  await owner.getByRole('button', { name: 'New period' }).click();
  await owner.getByLabel('First day').fill(day(-10));
  await owner.getByLabel('Last day').fill(day(-1));
  await owner.getByRole('button', { name: 'Create period' }).click();
  await owner.getByRole('list', { name: 'Pay periods' }).getByRole('link').click();
  await owner.getByRole('button', { name: 'Add a correction' }).click();
  await dialog(owner).getByLabel('Coach', { exact: true }).selectOption({ label: 'Ann Archer' });
  await dialog(owner).getByLabel('Amount').fill('5.25');
  await dialog(owner).getByLabel('Reason').fill('Set up the hall');
  await loseNextAnswer(owner, '/orgs/*/pay-periods/*/corrections');
  await dialog(owner).getByRole('button', { name: 'Add correction' }).click();
  await expect(alert(dialog(owner))).toContainText('Could not reach the server');
  await dialog(owner).getByLabel('Amount').fill('52.50');
  await dialog(owner).getByRole('button', { name: 'Add correction' }).click();
  await expect(alert(dialog(owner))).toContainText('We already received this, with different details');
  // Closing it shows what was saved.
  await dialog(owner).getByRole('button', { name: 'Cancel' }).click();
  await expect(owner.getByRole('cell', { name: '$5.25' }).first()).toBeVisible();
  await owner.getByRole('button', { name: 'Close period' }).click();
  await dialog(owner).getByRole('button', { name: 'Close period' }).click();
  await expect(owner.getByText('Closed. These figures no longer change.')).toBeVisible();
  const [download] = await Promise.all([owner.waitForEvent('download'), owner.getByRole('link', { name: 'Export totals (CSV)' }).click()]);
  expect(download.suggestedFilename()).toMatch(/^pay-coaches-.*\.csv$/);

  const { response } = await ann.api.GET('/v1/orgs/{orgId}/pay-periods', { params: { path: { orgId: gym.id } } });
  expect(response.status).toBe(403);
  const coach = await open(ann);
  await coach.goto('/coaches?tab=pay');
  await expect(coach.getByText('Ann Archer').first()).toBeVisible();
  await expect(coach.getByText('Pay periods')).toHaveCount(0);
});

test('a member sees who coaches and what the coach is about', async ({ open, gym }) => {
  const { id: locationId } = await gym.addLocation();
  const ann = await gym.addCoach('Ann Archer');
  await ok(ann.api.PATCH('/v1/orgs/{orgId}/coaching/profile', { params: { path: { orgId: gym.id } }, body: { name: 'Ann Archer', photoUrl: null, bio: 'Loves slow mornings.' } }));
  await gym.addDaily(locationId, 'Yoga', { coachUserId: ann.userId });
  const member = await open(await gym.addMember());
  await member.goto('/member');
  await member.getByRole('button', { name: 'Ann Archer' }).first().click();
  await expect(member.getByText('Loves slow mornings.')).toBeVisible();
});
