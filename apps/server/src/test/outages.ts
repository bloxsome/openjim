import { ProviderAccessError, type FakePaymentProvider } from '@openjim/provider-kit';

type Call = 'charge' | 'listMethods' | 'refund' | 'detachMethod' | 'beginMethodSetup' | 'beginInPersonPayment' | 'presentOnReader' | 'readerPaymentState';

async function failing<T>(fake: FakePaymentProvider, what: Call[], fail: (real: () => Promise<unknown>) => Promise<never>, run: () => Promise<T>): Promise<T> {
  const real = Object.fromEntries(what.map((call) => [call, fake[call].bind(fake) as (...args: unknown[]) => Promise<unknown>]));
  Object.assign(fake, Object.fromEntries(what.map((call) => [call, (...args: unknown[]) => fail(() => real[call]!(...args))])));
  try {
    return await run();
  } finally {
    Object.assign(fake, real);
  }
}

/** Have the provider refuse the gym's keys, as after they were revoked. */
export const withKeysRefused = <T>(fake: FakePaymentProvider, run: () => Promise<T>): Promise<T> =>
  failing(fake, ['charge', 'refund', 'listMethods', 'detachMethod'], async () => {
    throw new ProviderAccessError('The key was revoked');
  }, run);

/** Have a provider call fail as if its answer was lost: done there, unknown here. Or, when it was not `reached`, not done at all. */
export function losingTheAnswerOf<T>(fake: FakePaymentProvider, what: Call, run: () => Promise<T>, reached = true): Promise<T> {
  return failing(fake, [what], async (real) => {
    if (reached) await real();
    throw new Error('connection reset');
  }, run);
}
