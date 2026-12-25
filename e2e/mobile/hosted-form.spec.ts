import { MOBILE } from '../support/env.ts';
import { HostedForm, UNSAFE_URLS } from '../support/hosted-form.ts';
import { openPhone, type Phone } from '../support/phone.ts';
import { expect, test } from '../support/test.ts';

const ADD = /^(Add payment method|Use another payment method)$/;

/** Leaves for the provider's page and comes back with the browser's own button, so without the provider's link. */
async function leaveAndComeBack(phone: Phone, form: HostedForm): Promise<void> {
  await phone.button(ADD).click();
  await phone.button('Add card').click();
  await phone.page.waitForURL(form.url);
  await phone.page.goBack();
}

test('a card saved on the provider’s page is selected on the screen the member left, once', async ({ open, gym }) => {
  const plan = await gym.addPack('2-class pack', 2);
  const phone = await openPhone(open, await gym.addMember());
  const form = await HostedForm.on(phone.page);
  await phone.tab('Membership').click();
  await phone.button('Buy 2-class pack').click();
  await expect(phone.text('Pay with')).toBeVisible();
  await phone.topButton(ADD).click();
  await phone.button('Add card').click();
  await form.saveCard('4242');
  await form.goBack('done');
  expect(form.setups).toEqual([{ kind: 'card', returnUrl: `${MOBILE}/plan/${plan.id}` }]);
  await expect(phone.text('Visa ending 4242 is ready to use.')).toBeVisible();
  await expect(phone.radio('Visa ending 4242')).toBeChecked();
  await expect(phone.button(/^Pay /)).toBeEnabled();
  await expect(phone.page).toHaveURL(`/plan/${plan.id}`);

  // Opening the return address again announces nothing and asks for nothing.
  await phone.page.goto('/membership?setup=done');
  await expect(phone.button('Remove Visa ending 4242')).toBeVisible();
  await expect(phone.page).toHaveURL('/membership');
  await expect(phone.page.getByText('Payment method saved')).toHaveCount(0);
  expect(form.syncs).toBe(1);
});

test('the member comes back without the provider’s link, looks twice, or gives up', async ({ open, gym }) => {
  const phone = await openPhone(open, await gym.addMember());
  const form = await HostedForm.on(phone.page);
  await phone.page.goto('/membership');
  await leaveAndComeBack(phone, form);
  const refresh = phone.button("I've finished — refresh");
  await refresh.click();
  await expect(phone.text('Nothing new yet')).toBeVisible();
  await phone.page.goForward();
  await form.saveCard('1881');
  await phone.page.goBack();
  await expect(phone.text('Visa ending 1881 is ready to use.')).toBeVisible();
  await expect(refresh).toBeHidden();

  await leaveAndComeBack(phone, form);
  await phone.button('Stop waiting').click();
  await expect(phone.text('No payment method was added.')).toBeVisible();
  await expect(refresh).toBeHidden();
});

test('only an https address from the provider is opened', async ({ open, gym }) => {
  const phone = await openPhone(open, await gym.addMember());
  const form = await HostedForm.on(phone.page);
  await phone.page.goto('/membership');
  await phone.button(ADD).click();
  for (const [i, url] of UNSAFE_URLS.entries()) {
    form.url = url;
    await phone.button('Add card').click();
    await expect.poll(() => form.setups.length).toBe(i + 1);
    await expect(phone.text(/sent a link this app will not open/)).toBeVisible();
    await expect(phone.page).toHaveURL('/membership');
  }
});
