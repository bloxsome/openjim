import { Gym, ok, PASSWORD } from '../support/gym.ts';
import { openPhone } from '../support/phone.ts';
import { expect, test } from '../support/test.ts';

const DEFAULT = 'rgb(37, 99, 235)';
const TEAL = 'rgb(15, 118, 110)';
const PURPLE = 'rgb(109, 40, 217)';

test('the app has the color of the gym it shows, as a member and as staff, until signing out', async ({ open, gym }) => {
  const other = await Gym.create('Other gym');
  await gym.setBrandColor('#0f766e');
  await other.setBrandColor('#6d28d9');
  const sam = await gym.addMember('Sam', 'Both');
  await ok(sam.api.POST('/v1/public/orgs/{slug}/join', { params: { path: { slug: other.slug } }, body: { firstName: 'Sam', lastName: 'Both', email: sam.email, password: PASSWORD } }));
  await gym.addStaff('Front desk', 'Sam Both', sam.email);
  await other.addStaff('Front desk', 'Sam Both', sam.email);

  const phone = await openPhone(open, sam);
  const openTab = (name: 'Profile' | 'Today' | 'Account') => phone.tab(name).getByText(name);
  await expect(phone.button('As staff')).toHaveCSS('background-color', DEFAULT);

  await phone.button('As a member').click();
  await phone.tab('Profile').click();
  await phone.radio(gym.name).click();
  await expect(openTab('Profile')).toHaveCSS('color', TEAL);
  await phone.tab('Schedule').click();
  await expect(phone.page.getByRole('tab', { name: /^Today \d+, / })).toHaveCSS('background-color', TEAL);
  await phone.tab('Profile').click();
  await phone.radio(other.name).click();
  await expect(openTab('Profile')).toHaveCSS('color', PURPLE);

  // Each mode has a gym of its own.
  await phone.button('Switch to staff mode').click();
  await phone.tab('Account').click();
  await phone.radio(new RegExp(gym.name)).click();
  await expect(openTab('Account')).toHaveCSS('color', TEAL);
  await phone.button('Switch to member mode').click();
  await phone.tab('Profile').click();
  await expect(openTab('Profile')).toHaveCSS('color', PURPLE);
  await phone.button('Switch to staff mode').click();
  await phone.tab('Account').click();
  await expect(openTab('Account')).toHaveCSS('color', TEAL);
  await phone.radio(new RegExp(other.name)).click();
  // The app starts again at the first tab there.
  await expect(openTab('Today')).toHaveCSS('color', PURPLE);
  await phone.tab('Account').click();

  await phone.button('Sign out').click();
  await expect(phone.button('Sign in')).toHaveCSS('background-color', DEFAULT);
});

test('joining a gym takes its color once it is found', async ({ open, gym }) => {
  await gym.setBrandColor('#0f766e');
  const phone = await openPhone(open, undefined, '/join');
  await phone.field('Gym code or join link').fill(gym.slug);
  await expect(phone.button('Find gym')).toHaveCSS('background-color', DEFAULT);
  await phone.button('Find gym').click();
  await expect(phone.button(`Join ${gym.name}`)).toHaveCSS('background-color', TEAL);
  await phone.button('Not your gym? Change').click();
  await expect(phone.button('Find gym')).toHaveCSS('background-color', DEFAULT);
});
