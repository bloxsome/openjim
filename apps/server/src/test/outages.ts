import type { FakePaymentProvider } from '@openjim/provider-kit';

type Call = 'charge' | 'refund' | 'detachMethod' | 'beginMethodSetup' | 'beginInPersonPayment' | 'presentOnReader' | 'readerPaymentState';

/** Have a provider call fail as if its answer was lost: done there, unknown here. Or, when it was not `reached`, not done at all. */
export async function losingTheAnswerOf<T>(fake: FakePaymentProvider, what: Call, run: () => Promise<T>, reached = true): Promise<T> {
  const real = fake[what].bind(fake) as (...args: unknown[]) => Promise<unknown>;
  Object.assign(fake, {
    [what]: async (...args: unknown[]) => {
      if (reached) await real(...args);
      throw new Error('connection reset');
    },
  });
  try {
    return await run();
  } finally {
    Object.assign(fake, { [what]: real });
  }
}
