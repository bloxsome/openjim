import type { Page } from '@playwright/test';
import { apiPath } from './test.ts';

const FORM = 'https://checkout.provider.test/form';
const METHODS = '/my/orgs/*/payment-methods';

/** Addresses that must never be opened, whatever the provider or the API says. */
export const UNSAFE_URLS = ['javascript:alert(document.domain)', 'http://checkout.provider.test/form', 'data:text/html,<h1>x</h1>'];

interface Method {
  id: string;
  personId: string;
  provider: string;
  kind: string;
  brand: string;
  last4: string;
  isDefault: boolean;
}

/**
 * A payment provider that takes card details on a page of its own, as Stripe does. A real one cannot be
 * used in tests, so its answers and its page are made up here; everything the apps do with them is real.
 */
export class HostedForm {
  /** What the provider answers when asked for the address of its form. */
  url = FORM;
  readonly setups: Array<{ kind: string; returnUrl: string }> = [];
  syncs = 0;
  private atProvider: Method[] = [];
  private known: Method[] = [];

  private constructor(private readonly page: Page) {}

  /** For the member who uses this page. */
  static async on(page: Page): Promise<HostedForm> {
    const form = new HostedForm(page);
    await page.route(apiPath('/my/orgs/*/payment-options'), (route) => route.fulfill({ json: { provider: 'stripe', hostedSetup: true, webFormUrl: null, methods: ['card'] } }));
    await page.route(apiPath(METHODS), (route) => route.fulfill({ json: form.known }));
    await page.route(apiPath(`${METHODS}/setup`), (route) => {
      form.setups.push(route.request().postDataJSON());
      return route.fulfill({ json: { provider: 'stripe', data: { url: form.url } } });
    });
    await page.route(apiPath(`${METHODS}/sync`), (route) => {
      form.syncs++;
      form.known = form.atProvider;
      return route.fulfill({ json: form.known });
    });
    await page.route(FORM, (route) => route.fulfill({ contentType: 'text/html', body: '<h1>The provider’s form</h1>' }));
    return form;
  }

  /** The person saves a card on the provider's page; the server hears of it when it asks. */
  async saveCard(last4: string): Promise<void> {
    await this.page.waitForURL(FORM);
    const id = `00000000-0000-4000-8000-00000000${last4}`;
    this.atProvider = [...this.atProvider, { id, personId: id, provider: 'stripe', kind: 'card', brand: 'visa', last4, isDefault: this.atProvider.length === 0 }];
  }

  /** The provider sends the browser back to where it came from, saying how it went. */
  async goBack(result: 'done' | 'canceled'): Promise<void> {
    await this.page.waitForURL(FORM);
    const url = new URL(this.setups.at(-1)!.returnUrl);
    url.searchParams.append('setup', result);
    await this.page.goto(url.toString());
  }
}
