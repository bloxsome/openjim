import { CURRENCIES, currencyDigits } from '@openjim/contracts';
import { StripePaymentProvider } from '@openjim/payments-stripe';
import { UnsupportedCapabilityError } from '@openjim/provider-kit';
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

  it('does not keep a gym that charges through a provider already from connecting it again', async () => {
    const { org, owner } = await gymIn('XPF');
    await h.db.pool.query("update orgs set payment_provider = 'fake' where id = $1", [org!.id]);
    expect((await call(owner!, 'PUT', '/payment-provider', { provider: 'fake' })).statusCode).toBe(200);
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

it('charges through Stripe only where both count in the same unit, or the adapter converts', async () => {
  const stripe = new StripePaymentProvider({ credentials: async () => undefined });
  const org = { orgId: 'none', account: {} };
  // Those Stripe's documentation lists without decimals; every other one has two there.
  const whole = 'BIF CLP DJF GNF JPY KMF KRW MGA PYG RWF VND VUV XAF XOF XPF'.split(' ');
  const converted = ['ISK', 'UGX'];
  for (const currency of CURRENCIES) {
    const checkout = { idempotencyKey: 'k', amount: { amount: 100, currency }, saveMethod: false, successUrl: 'https://gym.example/', cancelUrl: 'https://gym.example/' };
    const refused = await stripe.createCheckout(org, checkout).catch((err: unknown) => err instanceof UnsupportedCapabilityError);
    const same = currencyDigits(currency) === (whole.includes(currency) ? 0 : 2);
    expect([currency, refused]).toEqual([currency, !same && !converted.includes(currency)]);
  }
  for (const currency of (await stripe.capabilities(org)).currencies) expect(CURRENCIES).toContain(currency);
});
