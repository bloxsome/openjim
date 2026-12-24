import type { Page } from '@playwright/test';

export const row = (page: Page, text: string | RegExp) => page.getByRole('row').filter({ hasText: text });
export const item = (page: Page, text: string | RegExp) => page.getByRole('listitem').filter({ hasText: text });
export const card = (page: Page, title: string) => page.locator('section').filter({ has: page.getByRole('heading', { name: title, exact: true, level: 2 }) });
export const dialog = (page: Page) => page.getByRole('dialog');
export const nav = (page: Page, name: string) => page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name, exact: true });
/** The message of a refusal, as opposed to the alert Next.js announces page changes with. */
export const alert = (scope: Page | ReturnType<typeof dialog>) => scope.locator('[role=alert]:not(#__next-route-announcer__)').filter({ hasText: /\S/ });
/** A scanner that acts as a keyboard: it types what it reads and presses Enter. */
export async function scan(page: Page, text: string): Promise<void> {
  await page.keyboard.type(text, { delay: 5 });
  await page.keyboard.press('Enter');
}
