import { WEB } from '../support/env.ts';
import { expectSent, linkSentTo, outbox } from '../support/outbox.ts';
import { expect, loseNextAnswer, test } from '../support/test.ts';
import { alert, dialog, row } from '../support/web.ts';

const PREVIEW = 'iframe[title="Email preview"]';

test('edit a built-in template: live preview, unknown fields refused, test email, restore', async ({ owner, gym }) => {
  await owner.goto('/messages/templates');
  await expect(owner.getByRole('list', { name: 'Invites' })).toContainText('Always on');
  await expect(owner.getByRole('list', { name: 'Invites' }).getByRole('switch')).toHaveCount(0);
  await owner.getByRole('link', { name: 'Receipt', exact: true }).click();
  const body = owner.getByLabel('Message', { exact: true });
  await body.fill('Hello \n\n**Thanks!**');
  await body.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(6, 6));
  await owner.getByRole('button', { name: 'First name' }).click();
  await expect(body).toHaveValue('Hello {{person.firstName}}\n\n**Thanks!**');
  const preview = owner.frameLocator(PREVIEW);
  await expect(preview.locator('body')).toContainText('Hello Mia');
  await expect(preview.locator('strong')).toHaveText('Thanks!');
  await expect(owner.getByText('The link to the member page only goes to people with an account.')).toBeVisible();

  // Leaving with unsaved text asks first.
  owner.once('dialog', (d) => void d.dismiss());
  await owner.getByRole('link', { name: '← Templates' }).click();
  await expect(owner).toHaveURL('/messages/templates/billing.receipt');

  await body.fill('Hi {{nope.field}}');
  await owner.getByRole('button', { name: 'Save template' }).click();
  await expect(alert(owner)).toHaveCount(2);
  await expect(alert(owner).first()).toContainText('Unknown merge field: {{nope.field}}');
  await body.fill('Changed receipt');
  await owner.getByRole('button', { name: 'Send me a test' }).click();
  await expect(owner.getByText(`Sent to ${gym.owner.email}.`)).toBeVisible();
  await expectSent(gym.owner.email, 'Changed receipt');
  await owner.getByRole('button', { name: 'Save template' }).click();
  await expect(owner.getByText('Template saved.')).toBeVisible();

  await owner.getByRole('link', { name: '← Templates' }).click();
  const receipt = owner.getByRole('listitem').filter({ has: owner.getByRole('link', { name: 'Receipt', exact: true }) });
  await expect(receipt).toContainText('Changed');
  await receipt.getByRole('switch').click();
  await expect(receipt).toContainText('Off');
  await receipt.getByRole('link').click();
  await expect(owner.getByText('Switched off')).toBeVisible();
  await owner.getByRole('button', { name: 'Restore original' }).click();
  await dialog(owner).getByRole('button', { name: 'Restore original' }).click();
  await expect(body).toHaveValue(/We received your payment/);
});

test('nothing written in a message can run or load in the preview', async ({ owner }) => {
  await owner.goto('/messages/templates/billing.receipt');
  await owner.getByLabel('Message', { exact: true }).fill('<script>window.top.ran = 1</script><img src=x onerror="window.top.ran=1">');
  const preview = owner.frameLocator(PREVIEW);
  await expect(preview.locator('body')).toContainText('<script>window.top.ran = 1</script>');
  await expect(preview.locator('script, img')).toHaveCount(0);
  await expect(owner.locator(PREVIEW)).toHaveAttribute('sandbox', '');
  expect(await owner.evaluate(() => 'ran' in window)).toBe(false);
});

test('templates of the gym’s own: a marketing email and a long text', async ({ owner, gym }) => {
  await gym.allowMarketing();
  await owner.goto('/messages/templates/new');
  await owner.getByRole('radio', { name: /Marketing/ }).check();
  await owner.getByLabel('Template name').fill('Spring offer');
  await owner.getByLabel('Subject').fill('Spring offer for ');
  await owner.getByRole('button', { name: 'First name' }).click();
  await owner.getByLabel('Message', { exact: true }).fill('Bring a friend.');
  await expect(owner.getByTestId('preview')).toContainText('Spring offer for Mia');
  await expect(owner.frameLocator(PREVIEW).locator('body')).toContainText('Unsubscribe');
  await owner.getByRole('button', { name: 'Create template' }).click();
  await expect(owner).toHaveURL(/templates\/[0-9a-f-]{36}$/);

  await owner.goto('/messages/templates/new');
  await owner.getByLabel('Channel').selectOption('sms');
  await owner.getByLabel('Template name').fill('Long text');
  await owner.getByLabel('Message', { exact: true }).fill('Hello '.repeat(40));
  await expect(owner.getByText('Sent as 2 texts')).toBeVisible();
  await owner.getByRole('button', { name: 'Create template' }).click();
  await expect(owner).toHaveURL(/templates\/[0-9a-f-]{36}$/);
  await owner.getByRole('button', { name: 'Delete template' }).click();
  await dialog(owner).getByRole('button', { name: 'Delete template' }).click();
  await expect(owner).toHaveURL('/messages/templates');
  await expect(owner.getByRole('list', { name: 'Your templates' }).getByRole('listitem')).toHaveCount(1);
  await expect(owner.getByRole('list', { name: 'Your templates' })).toContainText('Spring offer');
});

test('a direct message goes out once after a double click and after a lost answer', async ({ owner, gym }) => {
  await gym.allowMarketing();
  const ana = await gym.addPerson('Ana', 'Tester', { phone: '555 234 5678' });
  await owner.goto(`/people/${ana.id}?tab=messages`);
  await owner.getByRole('button', { name: 'Send message' }).click();
  await dialog(owner).getByLabel('Subject').fill('Your bag');
  await dialog(owner).getByLabel('Message', { exact: true }).fill('We found your bag');
  const send = dialog(owner).getByRole('button', { name: 'Send', exact: true });
  await send.dblclick();
  await expect(dialog(owner)).toContainText(`Sent to ${ana.email}.`);
  await expectSent(ana.email!, 'We found your bag');

  await dialog(owner).getByRole('button', { name: 'Write another' }).click();
  await dialog(owner).getByLabel('Subject').fill('Class moved');
  await dialog(owner).getByLabel('Message', { exact: true }).fill('Your class moved to six');
  await loseNextAnswer(owner, '/orgs/*/people/*/messages');
  await send.click();
  await expect(alert(dialog(owner))).toContainText('Could not reach the server');
  await send.click();
  await expect(dialog(owner)).toContainText(`Sent to ${ana.email}.`);
  await expectSent(ana.email!, 'Your class moved to six');
  await dialog(owner).getByRole('button', { name: 'Done' }).click();
  await expect(row(owner, 'Class moved')).toHaveCount(1);
  await expect(row(owner, 'Class moved')).toContainText('Sent');
});

test('an address the provider refuses is shown as blocked', async ({ owner, gym }) => {
  const rex = await gym.addPerson('Rex', 'Tester', { email: 'reject@example.com' });
  await owner.goto(`/people/${rex.id}?tab=messages`);
  await owner.getByRole('button', { name: 'Send message' }).click();
  await dialog(owner).getByLabel('Subject').fill('Hello');
  await dialog(owner).getByLabel('Message', { exact: true }).fill('Hello Rex');
  await dialog(owner).getByRole('button', { name: 'Send', exact: true }).click();
  await expect(dialog(owner)).toContainText('Could not be sent: No such recipient.');
  await dialog(owner).getByRole('button', { name: 'Done' }).click();
  await expect(owner.getByRole('list', { name: 'Blocked addresses' })).toContainText('reject@example.com');
});

test('marketing needs consent, and the link in it withdraws that consent only on the button', async ({ owner, page, gym }) => {
  await gym.allowMarketing();
  await gym.addTemplate({ name: 'Spring offer', channel: 'email', category: 'marketing', subject: 'Spring offer', body: 'Bring a friend.' });
  const ana = await gym.addPerson('Ana');
  await owner.goto(`/people/${ana.id}?tab=messages`);
  const sendOffer = async () => {
    await owner.getByRole('button', { name: 'Send message' }).click();
    await dialog(owner).getByLabel('Message to send').selectOption({ label: 'Spring offer' });
    await dialog(owner).getByRole('button', { name: 'Send', exact: true }).click();
  };
  await sendOffer();
  await expect(dialog(owner)).toContainText('Not sent: Has not agreed to marketing messages on this channel.');
  await dialog(owner).getByRole('button', { name: 'Done' }).click();
  await expect(row(owner, 'Spring offer')).toContainText('Not sent');

  await owner.getByRole('switch', { name: 'Marketing by email' }).click();
  await expect.poll(async () => (await gym.messagingOf(ana.id)).marketingEmail).toBe(true);
  await sendOffer();
  await expect(dialog(owner)).toContainText(`Sent to ${ana.email}.`);

  const link = await linkSentTo(ana.email!, 'unsubscribe');
  await page.goto(link);
  await expect(page.getByText(gym.name).first()).toBeVisible();
  expect((await gym.messagingOf(ana.id)).marketingEmail).toBe(true);
  await page.getByRole('button', { name: 'Unsubscribe' }).click();
  await expect(page.getByText('You will not get any more marketing emails')).toBeVisible();
  expect((await gym.messagingOf(ana.id)).marketingEmail).toBe(false);
  await page.reload();
  await expect(page.getByText('You are already unsubscribed')).toBeVisible();
  for (const query of ['', '?m=nonsense', '?m=00000000-0000-4000-8000-000000000000']) {
    await page.goto(`${WEB}/unsubscribe${query}`);
    await expect(page.getByText('This link is not valid.')).toBeVisible();
  }
});

test('the log filters by status and channel, opens a message, and leads to the person', async ({ owner, gym }) => {
  const ana = await gym.addPerson('Ana', 'Tester');
  const rex = await gym.addPerson('Rex', 'Tester', { email: 'reject@example.com' });
  await gym.write(ana.id, 'Your bag');
  await gym.write(rex.id, 'Hello');
  await expectSent(ana.email!, 'Your bag');
  await owner.goto('/messages');
  await expect(row(owner, 'reject@example.com')).toContainText('No such recipient');
  await owner.getByLabel('Status').selectOption('failed');
  await expect(row(owner, 'Your bag')).toHaveCount(0);
  await owner.getByLabel('Status').selectOption('');
  await owner.getByLabel('Channel').selectOption('sms');
  await expect(row(owner, 'reject@example.com')).toHaveCount(0);
  await owner.getByLabel('Channel').selectOption('');
  await owner.getByRole('button', { name: 'Your bag' }).click();
  await expect(owner.frameLocator('iframe[title="Email"]').locator('body')).toContainText('Your bag');
  await expect(owner.locator('iframe[title="Email"]')).toHaveAttribute('sandbox', '');
  await dialog(owner).getByRole('button', { name: 'Close' }).click();
  await row(owner, 'Your bag').getByRole('link', { name: 'Ana Tester' }).click();
  await expect(owner.getByRole('heading', { level: 1, name: 'Ana Tester' })).toBeVisible();
});

test('a long log loads in parts', async ({ owner, gym }) => {
  const { id } = await gym.addPerson('Ana');
  for (let i = 0; i < 52; i += 13) await Promise.all(Array.from({ length: 13 }, () => gym.write(id, 'Bulk')));
  await owner.goto('/messages');
  await expect(row(owner, 'Bulk')).toHaveCount(50);
  await owner.getByRole('button', { name: 'Load more' }).click();
  await expect(row(owner, 'Bulk')).toHaveCount(52);
  await expect(owner.getByRole('button', { name: 'Load more' })).toHaveCount(0);
});

test('a text written during quiet hours waits and can be canceled', async ({ owner, gym }) => {
  await gym.setQuietNow();
  const ana = await gym.addPerson('Ana', 'Tester', { phone: '555 234 5679' });
  await owner.goto(`/people/${ana.id}?tab=messages`);
  await owner.getByRole('button', { name: 'Send message' }).click();
  await dialog(owner).getByLabel('Send by').selectOption('sms');
  await dialog(owner).getByLabel('Message', { exact: true }).fill(`Quiet ${gym.name}`);
  await dialog(owner).getByRole('button', { name: 'Send', exact: true }).click();
  await expect(dialog(owner)).toContainText('It is waiting and goes out');
  await dialog(owner).getByRole('button', { name: 'Done' }).click();
  await row(owner, 'Quiet').getByRole('button', { name: 'Cancel sending' }).click();
  await expect(row(owner, 'Quiet')).toContainText('Canceled');
  expect((await outbox('+15552345679')).filter((m) => m.body.includes(gym.name))).toEqual([]);
});
