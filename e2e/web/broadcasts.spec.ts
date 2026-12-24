import type { Gym } from '../support/gym.ts';
import { expectSent } from '../support/outbox.ts';
import { expect, loseNextAnswer, test } from '../support/test.ts';
import { alert, dialog, row } from '../support/web.ts';

/** Three members and a lead; two members and the lead agreed to marketing email. */
async function addAudience(gym: Gym) {
  const [ada, ben, cyd, lea] = await Promise.all([gym.addPerson('Ada'), gym.addPerson('Ben'), gym.addPerson('Cyd'), gym.addPerson('Lea', 'Tester', { status: 'lead' })]);
  for (const person of [ada, ben, lea]) await gym.agree(person.id, { marketingEmail: true });
  return { ada, ben, cyd, lea };
}

test('nobody can be reached until the gym has a postal address', async ({ owner, gym }) => {
  await gym.addPerson('Ada');
  await owner.goto('/messages/broadcasts');
  await expect(owner.getByText('No broadcasts yet')).toBeVisible();
  await owner.getByRole('link', { name: 'New broadcast' }).click();
  await expect(owner.getByTestId('audience')).toContainText('Marketing email needs the gym’s postal address');
  await owner.getByLabel('Broadcast name').fill('Spring news');
  await owner.getByLabel('Subject').fill('News');
  await owner.getByLabel('Message', { exact: true }).fill('Hi');
  await owner.getByRole('button', { name: 'Review and send' }).click();
  await expect(alert(owner)).toContainText('Nobody can get this message as it is now.');
});

test('the audience follows the filter; what was confirmed is sent, once, even when the answer is lost', async ({ owner, gym }) => {
  await gym.allowMarketing();
  await gym.addMonthlyPlan('Monthly');
  const { ada, ben, lea } = await addAudience(gym);
  await owner.goto('/messages/broadcasts/new');
  const audience = owner.getByTestId('audience');
  await expect(audience).toContainText('3 of 4 people who match');
  await owner.getByLabel('Active members').check();
  await expect(audience).toContainText('2 of 3 people who match');
  await expect(audience).toContainText('Has not agreed to marketing');
  await owner.getByLabel('Not checked in for (days)').fill('0');
  await expect(alert(owner)).toContainText('The number of days is a whole number');
  await owner.getByLabel('Not checked in for (days)').fill('');
  await owner.getByLabel('Monthly').check();
  await expect(audience).toContainText('Nobody matches.');
  await owner.getByLabel('Monthly').uncheck();

  await owner.getByLabel('Broadcast name').fill('Spring news');
  await owner.getByLabel('Subject').fill('News for ');
  await owner.getByRole('button', { name: 'First name' }).click();
  await owner.getByLabel('Message', { exact: true }).fill('We open on Sundays.');
  await owner.getByRole('button', { name: 'Review and send' }).click();
  const confirm = dialog(owner).getByRole('button', { name: 'Send to 2 people' });
  await loseNextAnswer(owner, '/orgs/*/broadcasts');
  await confirm.click();
  await expect(alert(dialog(owner))).toContainText('Could not reach the server');
  await confirm.click();
  await expect(owner).toHaveURL(/broadcasts\/[0-9a-f-]{36}$/);
  await expect(owner.getByLabel('Message counts')).toHaveText(/Sent\s*2/);
  await expect(owner.getByLabel('Message counts')).toHaveText(/Not sent\s*1/);
  await expect(owner.getByRole('button', { name: 'Cancel broadcast' })).toHaveCount(0);
  for (const { email, firstName } of [ada, ben]) await expectSent(email!, `News for ${firstName}`);
  await expectSent(lea.email!, 'We open on Sundays', 0);

  await owner.getByRole('link', { name: '← Broadcasts' }).click();
  await expect(row(owner, 'Spring news')).toHaveCount(1);
  await expect(row(owner, 'Spring news')).toContainText('2 sent');
});

test('a broadcast by text waits for the end of quiet hours and can be canceled until then', async ({ owner, gym }) => {
  await gym.setQuietNow();
  const ada = await gym.addPerson('Ada', 'Tester', { phone: '555 234 1000' });
  await gym.agree(ada.id, { marketingSms: true });
  await gym.addTemplate({ name: 'Sunday text', channel: 'sms', category: 'marketing', body: 'We open on Sundays' });
  await owner.goto('/messages/broadcasts/new');
  await owner.getByLabel('Broadcast name').fill('Sundays');
  await owner.getByLabel('Send by').selectOption('sms');
  await owner.getByLabel('Message to send').selectOption({ label: 'Sunday text' });
  await expect(owner.getByTestId('preview')).toContainText('Reply STOP to opt out');
  await owner.getByRole('button', { name: 'Review and send' }).click();
  await dialog(owner).getByRole('button', { name: 'Send to 1 person' }).click();
  await expect(row(owner, 'Goes out')).toHaveCount(1);
  await owner.getByRole('button', { name: 'Cancel broadcast' }).click();
  await expect(dialog(owner)).toContainText('1 person will not get it.');
  await dialog(owner).getByRole('button', { name: 'Cancel broadcast' }).click();
  await expect(owner.getByLabel('Message counts')).toHaveText(/Canceled\s*1/);
});
