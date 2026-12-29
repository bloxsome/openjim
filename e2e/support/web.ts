import type { Page } from '@playwright/test';
import { chooseOption } from './test.ts';

/** The screen of a small phone, upright. */
export const PHONE = { width: 390, height: 844 };

export const row = (page: Page, text: string | RegExp) => page.getByRole('row').filter({ hasText: text });
export const item = (page: Page, text: string | RegExp) => page.getByRole('listitem').filter({ hasText: text });
export const card = (page: Page, title: string) => page.locator('section').filter({ has: page.getByRole('heading', { name: title, exact: true, level: 2 }) });
export const dialog = (page: Page) => page.getByRole('dialog');
export const nav = (page: Page, name: string) => page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name, exact: true });
/** The pages of the member area: links in the bar at the bottom of a phone, and at the top of a wide screen. */
export const memberNav = (page: Page, name: string) => page.getByRole('navigation', { name: 'Member' }).getByRole('link', { name, exact: true });
/** The message of a refusal, as opposed to the alert Next.js announces page changes with. */
export const alert = (scope: Page | ReturnType<typeof dialog>) => scope.locator('[role=alert]:not(#__next-route-announcer__)').filter({ hasText: /\S/ });
/** A scanner that acts as a keyboard: it types what it reads and presses Enter. */
export async function scan(page: Page, text: string): Promise<void> {
  await page.keyboard.type(text, { delay: 5 });
  await page.keyboard.press('Enter');
}
/** On someone's memberships: opens the dialog that sells them a plan, with this one chosen. */
export async function startSale(page: Page, plan: string): Promise<void> {
  await page.getByRole('button', { name: 'Sell a plan' }).click();
  await chooseOption(dialog(page).getByLabel('Plan'), plan);
}
