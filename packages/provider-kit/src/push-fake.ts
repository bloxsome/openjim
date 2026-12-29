import { randomUUID } from 'node:crypto';
import type { PushInput, PushProvider, PushReceipt, PushRejection, PushResult } from './push.js';

const GONE: PushRejection = { status: 'rejected', reason: 'device_gone', retryable: false, message: 'The app is no longer on this phone' };
const BUSY: PushRejection = { status: 'rejected', reason: 'rate_limited', retryable: true, message: 'Too many notifications' };

/**
 * Keeps notifications in memory. For development and tests. The word a token begins with chooses the outcome:
 *
 *   FakePush[gone…]     refused at once, the app was removed
 *   FakePush[stale…]    accepted, and the receipt says that the app was removed
 *   FakePush[busy…]     refused, worth retrying
 *   FakePush[lost…]     no answer: the outcome is unknown
 *   FakePush[quiet…]    accepted, and no receipt ever comes
 *   anything else       accepted and delivered
 */
export class FakePushProvider implements PushProvider {
  readonly id: string = 'fake-push';
  readonly displayName: string = 'Fake push (development only)';
  readonly channel = 'push';
  readonly sent: Array<{ input: PushInput; receiptId: string; at: Date }> = [];
  private readonly byReceipt = new Map<string, string>();

  constructor(
    /** Oldest notifications are dropped past this, so a development server does not grow forever. */
    private readonly keep = 500,
  ) {}

  private static outcome = (token: string) => /^FakePush\[(gone|stale|busy|lost|quiet)/.exec(token)?.[1];

  isToken(token: string): boolean {
    return /^FakePush\[[^\]]+\]$/.test(token);
  }

  async send(inputs: readonly PushInput[]): Promise<PushResult[]> {
    return inputs.map((input) => {
      const outcome = FakePushProvider.outcome(input.token);
      if (outcome === 'gone' || !this.isToken(input.token)) return GONE;
      if (outcome === 'busy') return BUSY;
      if (outcome === 'lost') return { status: 'unknown', message: 'Connection lost before the provider answered' };
      const receiptId = `receipt_fake_${randomUUID()}`;
      this.byReceipt.set(receiptId, input.token);
      this.sent.push({ input, receiptId, at: new Date() });
      while (this.sent.length > this.keep) this.byReceipt.delete(this.sent.shift()!.receiptId);
      return { status: 'accepted', receiptId };
    });
  }

  async receipts(receiptIds: readonly string[]): Promise<Map<string, PushReceipt>> {
    const known = new Map<string, PushReceipt>();
    for (const id of receiptIds) {
      const token = this.byReceipt.get(id);
      const outcome = token && FakePushProvider.outcome(token);
      if (token && outcome !== 'quiet') known.set(id, outcome === 'stale' ? GONE : { status: 'delivered' });
    }
    return known;
  }
}
