/**
 * Push port: notifications on the phones of people who use the app.
 *
 * OpenJim owns which messages go to a phone, whom they may reach, preferences,
 * quiet hours, retries and the log. A provider hands finished notifications to
 * Apple's and Google's services and says later what those made of them.
 *
 * The provider belongs to whoever publishes the app, not to a gym: a device's
 * token only works for the app it was issued to. There are therefore no
 * accounts per organization here.
 */

export interface PushInput {
  /** OpenJim's id of the message. Should a send be repeated, the phone shows one notification for it where the service allows that. */
  messageId: string;
  /** Names one installation of the app on one device. A secret: whoever has it can write to that phone. */
  token: string;
  title: string;
  body: string;
  /** Handed to the app when the notification is opened. Passes through the push services, so nothing personal goes in. */
  data: Record<string, string>;
  /** Worth waking the phone for. */
  urgent: boolean;
  /** A phone that is switched off until then is not told any more. */
  expiresAt?: Date;
}

export type PushRejectReason =
  /** The app was removed or its token replaced. The token must not be used again. */
  | 'device_gone'
  /** The app's keys at Apple or Google are missing or wrong; only whoever publishes the app can change that. */
  | 'sender_not_ready'
  | 'unauthorized'
  | 'rate_limited'
  | 'content_rejected'
  | 'unavailable'
  | 'unknown';

/** Certainly not delivered. `message` is shown to staff and must not contain the token. */
export interface PushRejection {
  status: 'rejected';
  reason: PushRejectReason;
  retryable: boolean;
  message: string;
}

export type PushResult =
  /** Taken on, which says nothing yet about the phone: `receiptId` is what to ask with later. */
  | { status: 'accepted'; receiptId: string }
  | PushRejection
  /** No answer, so it may or may not have gone out. */
  | { status: 'unknown'; message: string };

/** `delivered` means that Apple or Google took it, not that anyone has seen it. */
export type PushReceipt = { status: 'delivered' } | PushRejection;

export interface PushProvider {
  /** Stable identifier stored with every device, e.g. "expo". */
  readonly id: string;
  readonly displayName: string;
  readonly channel: 'push';
  /** Whether this has the form of one of the service's tokens. */
  isToken(token: string): boolean;
  /**
   * Any number at once; the adapter divides them as its service wants. One result for each, in the same order. Never
   * throws: some of a large send may have gone out when the rest fails.
   */
  send(inputs: readonly PushInput[]): Promise<PushResult[]>;
  /** What became of accepted ones. Those not known yet are left out. Throws when the service cannot be asked. */
  receipts(receiptIds: readonly string[]): Promise<Map<string, PushReceipt>>;
}
