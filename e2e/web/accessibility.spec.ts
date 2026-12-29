import { randomUUID } from 'node:crypto';
import { expectAccessible } from '../support/a11y.ts';
import { newPhone, ok } from '../support/gym.ts';
import { expect, test } from '../support/test.ts';
import { inMinutes } from '../support/time.ts';
import { dialog, PHONE } from '../support/web.ts';

const STAFF = ['/', '/front-desk', '/till', '/people', '/leads', '/schedule', '/appointments', '/coaches', '/workouts', '/plans', '/billing', '/shop', '/reports', '/waivers', '/messages', '/inbox', '/settings'];

for (const colorScheme of ['light', 'dark'] as const) {
  test.describe(`on a ${colorScheme} device`, () => {
    test.use({ colorScheme });

    test('every staff screen, a profile and a dialog pass the accessibility rules', async ({ owner, gym }) => {
      test.setTimeout(180_000);
      await owner.emulateMedia({ colorScheme });
      await gym.takePayments();
      const { id: locationId } = await gym.addLocation();
      await gym.addClass(locationId, 'Morning Strength', inMinutes(40));
      const alex = await gym.addPerson('Alex', 'Member', { email: 'alex@example.com' });
      await gym.sell(alex.id, (await gym.addMonthlyPlan()).id);
      const phone = newPhone();
      const robin = await gym.addPerson('Robin', 'Lead', { status: 'lead', phone });
      await gym.receiveText(phone, 'Is there parking?');
      await gym.receiveText(newPhone(), 'Who is this?');
      const conversation = await ok(gym.owner.api.PUT('/v1/orgs/{orgId}/people/{personId}/conversation', { params: { path: { orgId: gym.id, personId: robin.id } } }));
      await ok(
        gym.owner.api.POST('/v1/orgs/{orgId}/conversations/{conversationId}/replies', {
          params: { path: { orgId: gym.id, conversationId: conversation.id } },
          body: { requestId: randomUUID(), channel: 'sms', body: 'Behind the building', seen: null, quietHours: 'send' },
        }),
      );

      for (const path of STAFF) {
        await owner.goto(path);
        await expect(owner.getByRole('heading', { level: 1 })).toBeVisible();
        await expect(owner.getByRole('status').filter({ hasText: 'Loading' })).toHaveCount(0);
        await expectAccessible(owner, path);
      }
      await owner.goto(`/people/${alex.id}`);
      await expect(owner.getByRole('heading', { level: 1, name: 'Alex Member' })).toBeVisible();
      await expectAccessible(owner, 'a profile');
      await owner.goto(`/inbox/${conversation.id}`);
      await expect(owner.getByRole('log')).toContainText('Is there parking?');
      await expectAccessible(owner, 'a conversation');
      await owner.setViewportSize(PHONE);
      await expectAccessible(owner, 'a conversation on a phone');
      await owner.setViewportSize({ width: 1280, height: 900 });
      await owner.goto('/people');
      await owner.getByRole('button', { name: 'Add person' }).first().click();
      await expect(dialog(owner)).toBeVisible();
      await expectAccessible(owner, 'the dialog to add a person');
      await owner.goto('/delete-account');
      await expect(owner.getByRole('heading', { name: 'To do first' })).toBeVisible();
      await expectAccessible(owner, 'an account that cannot be deleted yet');
    });

    test('the member area and the pages open to everyone pass the accessibility rules', async ({ page, open, gym }) => {
      test.setTimeout(120_000);
      await gym.takePayments();
      await gym.addWaiver();
      await gym.setMessaging({ memberMessages: true });
      const plan = await gym.addMonthlyPlan();
      const { id: locationId } = await gym.addLocation();
      const session = await gym.addClass(locationId, 'Open Workshop', inMinutes(40));
      await gym.addDaily(locationId, 'Yoga');
      const newcomer = await gym.addMember();
      const mia = await gym.addMember('Mia', 'Member');
      await gym.addCard(mia.personId);
      await gym.sell(mia.personId, plan.id);
      await gym.book(session.id, mia.personId);
      await gym.addFamily(mia.personId);
      await ok(mia.api.POST('/v1/my/orgs/{orgId}/conversation/messages', { params: { path: { orgId: gym.id } }, body: { requestId: randomUUID(), body: 'Can I bring a friend?' } }));
      for (const who of [newcomer, mia]) {
        const member = await open(who);
        await member.emulateMedia({ colorScheme });
        for (const path of ['/member', '/member/appointments', '/member/workouts', '/member/records', '/member/membership', '/member/messages', '/member/profile']) {
          await member.goto(path);
          await expect(member.getByText('Signed in as')).toBeVisible();
          await expect(member.getByRole('status').filter({ hasText: 'Loading' })).toHaveCount(0);
          await expectAccessible(member, `${path} of ${who.name}`);
        }
        if (who === newcomer) {
          await member.goto('/delete-account');
          await expect(member.getByRole('button', { name: 'Delete my account' })).toBeVisible();
          await expectAccessible(member, 'deleting an account');
        }
        await member.setViewportSize(PHONE);
        await member.goto('/member');
        await member.getByRole('button', { name: 'Show code' }).click();
        await expect(member.getByRole('img', { name: 'Your check-in code' })).toBeVisible();
        await expectAccessible(member, `the code of ${who.name} on a phone`);
      }

      for (const path of ['/login', '/register', '/forgot-password', `/join/${gym.slug}`, `/book/${gym.slug}`]) {
        await page.goto(path);
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
        await expect(page.getByRole('status').filter({ hasText: 'Loading' })).toHaveCount(0);
        await expectAccessible(page, path);
      }
    });
  });
}
