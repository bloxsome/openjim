import { expect, test as base, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { API, MOBILE, WEB } from './env.ts';
import { Gym, type Actor } from './gym.ts';
import { ZONE } from './time.ts';

export { expect };

/** What went wrong in any browser of a test, whether or not the test looked there. */
class Problems {
  private readonly found: string[] = [];
  private readonly allowed: RegExp[] = [];

  /** Accept what a test causes on purpose. */
  allow(pattern: RegExp): void {
    this.allowed.push(pattern);
  }

  watch(context: BrowserContext): void {
    context.on('weberror', (e) => this.found.push(`page error: ${e.error().stack ?? e.error().message}`));
    context.on('console', (m) => {
      // The browser logs every refused request; a refusal can be the right answer, and 5xx are caught below.
      if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) this.found.push(`console error: ${m.text()}`);
    });
    context.on('response', (r) => {
      if (r.status() >= 500) this.found.push(`${r.status()} from ${r.request().method()} ${r.url()}`);
    });
  }

  get unexpected(): string[] {
    return this.found.filter((p) => !this.allowed.some((a) => a.test(p)));
  }
}

/** Opens a browser of its own, signed in as `who` or signed out, where the gyms are or in another zone. */
export type Open = (who?: Actor, timezoneId?: string) => Promise<Page>;

interface Fixtures {
  /** Page errors, console errors and 5xx answers in any browser fail the test. */
  problems: Problems;
  /** A gym nobody else uses, with nothing in it but its owner. */
  gym: Gym;
  open: Open;
  /** The gym's owner, signed in. */
  owner: Page;
}

export const test = base.extend<Fixtures>({
  problems: async ({}, use) => {
    const problems = new Problems();
    await use(problems);
    expect(problems.unexpected, 'errors in the browser or the server').toEqual([]);
  },
  context: async ({ context, problems }, use) => {
    problems.watch(context);
    await use(context);
  },
  gym: async ({}, use) => use(await Gym.create()),
  open: async ({ browser, problems }, use) => {
    const contexts: BrowserContext[] = [];
    await use(async (who, timezoneId = ZONE) => {
      const context = await browser.newContext({ timezoneId, storageState: who && signedIn(who.token) });
      contexts.push(context);
      problems.watch(context);
      return context.newPage();
    });
    for (const context of contexts) await context.close();
  },
  owner: async ({ open, gym }, use) => use(await open(gym.owner)),
});

/** The session as the web app (cookie) and the member app's web build (local storage) keep it. */
const signedIn = (token: string) => ({
  cookies: [{ name: 'oj_session', value: token, domain: 'localhost', path: '/', expires: -1, httpOnly: true, secure: false, sameSite: 'Lax' as const }],
  origins: [{ origin: MOBILE, localStorage: [{ name: 'openjim.session', value: token }] }],
});

/** A route pattern for an API path, on whichever origin the app calls it. `*` stands for one part of the path. */
export const apiPath = (path: string) => new RegExp(`^(?:${[API, WEB, MOBILE].join('|')})/v1${path.replaceAll('*', '[^/?]+')}(?:\\?|$)`);

/** The next request reaches the server, but its answer is lost on the way back. */
export async function loseNextAnswer(page: Page, path: string): Promise<void> {
  await page.route(
    apiPath(path),
    async (route) => {
      await route.fetch();
      await route.abort();
    },
    { times: 1 },
  );
}

/** Choose the option whose words contain `text`; option labels often carry a price or a card number. */
export async function chooseOption(select: Locator, text: string): Promise<void> {
  const option = select.locator('option').filter({ hasText: text });
  await select.selectOption(await option.first().innerText().then((label) => ({ label })));
}

/** On a phone, everything must fit the width of the screen. */
export async function expectNoSidewaysScroll(page: Page): Promise<void> {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), 'page wider than the screen').toBeLessThanOrEqual(0);
}
