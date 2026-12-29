import { currencyDigits } from '@openjim/contracts';
import { StripePaymentProvider } from '@openjim/payments-stripe';
import { describe, expect, it } from 'vitest';
import { harnessForFile, orgCaller, unique, type Actor } from '../../test/harness.js';

const h = harnessForFile();
const call = orgCaller(h);

/** Sign a gym up with its prices in `defaultCurrency`. */
async function gymIn(defaultCurrency: string) {
  const payload = { email: `owner-${unique()}@example.com`, password: 'correct horse battery', name: 'Olive Owner', orgName: 'Iron Works', defaultCurrency };
  const res = await h.app.inject({ method: 'POST', url: '/v1/auth/register', payload });
  if (res.statusCode !== 201) return { refused: [res.statusCode, res.body] as const };
  const { token, user, memberships } = res.json();
  const org = memberships[0].org as { id: string; defaultCurrency: string };
  return { org, owner: { userId: user.id, orgId: org.id, token, headers: { authorization: `Bearer ${token}` } } as unknown as Actor };
}
const drop = (currency?: string) => ({ name: 'Drop-in', kind: 'drop_in', priceAmount: 1000, classCredits: 1, ...(currency ? { currency } : {}) });

describe('the currency of a gym', () => {
  it('is chosen at sign-up, from the currencies that exist', async () => {
    expect((await gymIn('huf')).org).toMatchObject({ defaultCurrency: 'HUF' });
    const { refused } = await gymIn('ZZZ');
    expect(refused?.[0]).toBe(400);
    expect(refused?.[1]).toContain('Unknown currency');
  });

  it('must be one the payment provider takes', async () => {
    const { owner } = await gymIn('XPF');
    const res = await call(owner!, 'PUT', '/payment-provider', { provider: 'fake' });
    expect([res.statusCode, res.json().error.message]).toEqual([400, 'Fake provider (development only) cannot take payments in XPF here']);
    expect((await call(owner!, 'GET', '/payment-provider')).json()).toMatchObject({ provider: null });
    // It can still be paid at the desk.
    expect((await call(owner!, 'POST', '/plans', drop())).json()).toMatchObject({ currency: 'XPF' });
  });

  it('may differ for a plan, unless the connected provider could not charge it', async () => {
    const { owner } = await gymIn('USD');
    const add = (currency: string) => call(owner!, 'POST', '/plans', drop(currency));
    expect((await add('XPF')).statusCode).toBe(201);
    expect((await add('ZZZ')).statusCode).toBe(400);
    expect((await call(owner!, 'PUT', '/payment-provider', { provider: 'fake' })).statusCode).toBe(200);
    expect((await add('EUR')).statusCode).toBe(201);
    expect((await add('XPF')).statusCode).toBe(400);
  });
});

it('stores amounts with the decimals the Stripe adapter counts on', async () => {
  const { currencies } = await new StripePaymentProvider({ credentials: async () => undefined }).capabilities({ orgId: 'none', account: {} });
  expect(currencies.filter((c) => currencyDigits(c) === 0).sort()).toEqual(['ISK', 'JPY', 'UGX']);
  expect(currencies.filter((c) => currencyDigits(c) > 2)).toEqual([]);
});
