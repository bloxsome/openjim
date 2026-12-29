import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { PushInput, PushProvider } from './push.js';

export interface PushProviderHarness {
  provider: PushProvider;
  /** A new token of a phone that has the app. */
  phone(): string;
  /** A token the service refuses at once because the app is gone. */
  gonePhone(): string;
  /** A token that is accepted, and whose receipt then says that the app is gone. */
  stalePhone(): string;
  /** What reached the service for this token, in order. */
  arrived(token: string): PushInput['title'][];
  /** A token for which the answer to a send gets lost. */
  lostPhone(): string;
}

const input = (token: string, extra: Partial<PushInput> = {}): PushInput => ({
  messageId: randomUUID(),
  token,
  title: 'Contract test',
  body: 'Hello',
  data: { to: 'bookings' },
  urgent: false,
  ...extra,
});

/** Contract every push adapter must pass. Call from the adapter's test file. */
export function describePushProviderContract(name: string, makeHarness: () => Promise<PushProviderHarness>): void {
  describe(`push provider contract: ${name}`, () => {
    it('has an id usable in addresses and knows its own tokens', async () => {
      const h = await makeHarness();
      expect(h.provider.id).toMatch(/^[a-z][a-z0-9-]*$/);
      expect(h.provider.isToken(h.phone())).toBe(true);
      for (const other of ['', 'nonsense', '+15551234567']) expect(h.provider.isToken(other)).toBe(false);
    });

    it('answers for each notification in order, however many there are', async () => {
      const h = await makeHarness();
      expect(await h.provider.send([])).toEqual([]);
      const phones = Array.from({ length: 250 }, (_, i) => (i === 120 ? h.gonePhone() : h.phone()));
      const results = await h.provider.send(phones.map((token, i) => input(token, { title: `Number ${i}` })));
      expect(results.map((r) => r.status)).toEqual(phones.map((_, i) => (i === 120 ? 'rejected' : 'accepted')));
      expect(phones.map((p) => h.arrived(p)).flat()).toEqual(phones.flatMap((_, i) => (i === 120 ? [] : [`Number ${i}`])));
      const ids = results.flatMap((r) => (r.status === 'accepted' ? [r.receiptId] : []));
      expect(new Set(ids).size).toBe(249);
    });

    it('says that a phone is gone, at once or by receipt, in words without its token', async () => {
      const h = await makeHarness();
      const [gone, stale, fine] = [h.gonePhone(), h.stalePhone(), h.phone()];
      const [refused, later, accepted] = await h.provider.send([input(gone), input(stale), input(fine)]);
      expect(refused).toMatchObject({ status: 'rejected', reason: 'device_gone', retryable: false });
      if (later?.status !== 'accepted' || accepted?.status !== 'accepted') throw new Error('expected both to be accepted');
      const receipts = await h.provider.receipts([later.receiptId, accepted.receiptId, 'made-up']);
      expect(receipts.get(accepted.receiptId)).toEqual({ status: 'delivered' });
      expect(receipts.get(later.receiptId)).toMatchObject({ status: 'rejected', reason: 'device_gone', retryable: false });
      expect(receipts.has('made-up')).toBe(false);
      expect(JSON.stringify([refused, ...receipts.values()])).not.toContain(gone);
      expect(JSON.stringify([refused, ...receipts.values()])).not.toContain(stale);
    });

    it('reports a lost answer as unknown and does not throw', async () => {
      const h = await makeHarness();
      const token = h.lostPhone();
      expect(await h.provider.send([input(token)])).toEqual([{ status: 'unknown', message: expect.stringMatching(/./) }]);
      expect(h.arrived(token).length).toBeLessThanOrEqual(1);
    });
  });
}
