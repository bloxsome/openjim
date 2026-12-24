import type { Page } from '@playwright/test';
import type { Actor } from './gym.ts';
import type { test } from './test.ts';

type Name = string | RegExp;
/** The tabs of staff mode. */
type StaffTab = 'Today' | 'Check in' | 'People' | 'My classes' | 'Account';

/** The member app on a phone. Its tabs and stacked screens stay in the page while hidden, so only what is visible counts. */
export class Phone {
  constructor(readonly page: Page) {}

  text = (words: Name, options?: { exact?: boolean }) => this.page.getByText(words, options).filter({ visible: true }).first();
  button = (name: Name, options?: { exact?: boolean }) => this.page.getByRole('button', { name, ...options }).filter({ visible: true }).first();
  field = (label: string) => this.page.getByLabel(label, { exact: true }).filter({ visible: true }).first();
  radio = (name: Name) => this.page.getByRole('radio', { name }).filter({ visible: true }).first();
  switch = (name: string) => this.page.getByRole('switch', { name }).filter({ visible: true }).first();
  tab = (name: 'Schedule' | 'Workouts' | 'Check in' | 'My bookings' | 'Membership' | 'Profile' | StaffTab) => this.page.getByRole('tab', { name: new RegExp(name) }).filter({ visible: true }).first();

  async saveTestMethod(label: string): Promise<void> {
    await this.radio(label).click();
    await this.button('Save test method').click();
  }
}

type Open = Parameters<Parameters<typeof test>[2]>[0]['open'];

/** Opens the app as someone who is signed in, at its first screen. */
export async function openPhone(open: Open, who?: Actor, path = '/', timezoneId?: string): Promise<Phone> {
  const page = await open(who, timezoneId);
  await page.goto(path);
  return new Phone(page);
}
