import type { Page } from '@playwright/test';
import type { PhoneNotifications, Permission } from '../../apps/mobile/src/lib/phone.types.ts';
import { API } from './env.ts';

type InPage = typeof globalThis & {
  openjimPhone: PhoneNotifications;
  handset: { permission: Permission; answer: Permission; asked: number; silenced: number; opened?: (data: unknown) => void; wanted?: (data: unknown) => boolean };
};

/** The part of a phone that a browser lacks: a permission, a token, and notifications to open. Set up before the app loads. */
export class Handset {
  private constructor(
    private readonly page: Page,
    readonly token: string,
  ) {}

  /** `answer` is what its owner says when the phone asks. */
  static async in(page: Page, token: string, answer: Permission = 'granted'): Promise<Handset> {
    await page.addInitScript(
      ([address, reply]) => {
        const here = globalThis as InPage;
        // The phone remembers its permission when the app starts again.
        const handset: InPage['handset'] = { permission: (localStorage.getItem('handset') as Permission | null) ?? 'ask', answer: reply, asked: 0, silenced: 0 };
        here.handset = handset;
        here.openjimPhone = {
          service: 'fake-push',
          platform: 'web',
          permission: async () => handset.permission,
          ask: async () => {
            handset.asked++;
            handset.permission = handset.answer;
            localStorage.setItem('handset', handset.permission);
            return handset.permission;
          },
          token: async () => address,
          onTokenChange: () => () => undefined,
          onOpened: (opened) => {
            handset.opened = opened;
            return () => undefined;
          },
          showIf: (wanted) => void (handset.wanted = wanted),
          silence: async () => void handset.silenced++,
          openSettings: async () => {
            handset.permission = 'granted';
            localStorage.setItem('handset', 'granted');
          },
        };
      },
      [`FakePush[${token}]`, answer] as const,
    );
    return new Handset(page, `FakePush[${token}]`);
  }

  /** How often the phone has shown its own question since the app started. */
  asked = () => this.page.evaluate(() => (globalThis as InPage).handset.asked);
  silenced = () => this.page.evaluate(() => (globalThis as InPage).handset.silenced);
  /** Someone taps a notification, as soon as the app listens. */
  async open(data: unknown): Promise<void> {
    await this.page.waitForFunction(() => (globalThis as InPage).handset.opened);
    await this.page.evaluate((link) => (globalThis as InPage).handset.opened!(link), data);
  }
  shows = (data: unknown) => this.page.evaluate((link) => (globalThis as InPage).handset.wanted!(link), data);
  /** The app comes back to the front. */
  resume = () => this.page.evaluate(() => void document.dispatchEvent(new Event('visibilitychange')));
}

export interface Notified {
  title: string;
  body: string;
  link: Record<string, string>;
}

/** What the server sent to a phone, newest first. */
export async function notified({ token }: { token: string }): Promise<Notified[]> {
  const page = await (await fetch(`${API}/v1/dev/outbox`)).text();
  const plain = (s: string) => s.replaceAll('&quot;', '"').replaceAll('&#39;', "'").replaceAll('&amp;', '&');
  return [...page.matchAll(/<b>([^<]*)<\/b> ([^<]*)<\/summary><pre>([^<]*)<\/pre><pre data-link>([^<]*)<\/pre>/g)]
    .filter(([, to]) => to === token)
    .map(([, , title, body, link]) => ({ title: plain(title!), body: plain(body!), link: JSON.parse(plain(link!)) }));
}
