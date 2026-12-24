import type { Page } from '@playwright/test';

/** The one sandbox account that the made-up Square behind the server knows (see square-server.ts). */
export const SQUARE = {
  applicationId: 'sandbox-sq0idb-e2e',
  accessToken: 'EAAA-e2e-sandbox-token',
  locationId: 'LMAIN',
  webhookSignatureKey: 'e2e-signature-key',
};

export const CARDS = { good: '4111 1111 1111 1111', refused: '4000 0000 0000 0002' };

const SCRIPT = 'https://sandbox.web.squarecdn.com/v1/square.js';

/** Runs in the page in place of Square's script: one input instead of Square's frame, and tokens the made-up Square knows. */
const FIELDS = `
window.squareCalls = [];
window.Square = {
  payments: (applicationId, locationId) => ({
    card: async () => {
      const input = document.createElement('input');
      input.setAttribute('aria-label', 'Card number');
      input.style.cssText = 'width: 100%; box-sizing: border-box; padding: 12px; border: 1px solid #ccc; border-radius: 6px';
      return {
        attach: async (target) => target.append(input),
        destroy: async () => (input.remove(), true),
        tokenize: async (details) => {
          window.squareCalls.push({ applicationId, locationId, details });
          if (!input.value) return { status: 'Invalid', errors: [{ type: 'VALIDATION_ERROR', field: 'cardNumber', message: 'Card number is not valid' }] };
          return { status: 'OK', token: (input.value === '${CARDS.refused}' ? 'cnon:card-nonce-declined:' : 'cnon:card-nonce-ok:') + Math.random() };
        },
      };
    },
  }),
};`;

/** Square's card fields cannot be loaded in tests, so a stand-in is served from their address. */
export async function serveSquareFields(page: Page): Promise<void> {
  await page.route(SCRIPT, (route) => route.fulfill({ contentType: 'text/javascript', body: FIELDS }));
}

/** The next attempt to load Square's script fails. */
export async function blockSquareFieldsOnce(page: Page): Promise<void> {
  await page.route(SCRIPT, (route) => route.abort(), { times: 1 });
}

/** What the page told Square about the card, in the order it was saved. */
export const squareCalls = (page: Page): Promise<unknown[]> => page.evaluate(() => (window as unknown as { squareCalls: unknown[] }).squareCalls);
