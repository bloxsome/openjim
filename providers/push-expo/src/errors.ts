import type { PushRejection } from '@openjim/provider-kit';

/** What Expo says about one notification, in a ticket or a receipt. */
export interface ExpoErrorBody {
  message?: string;
  details?: { error?: string };
}

const rejection = (reason: PushRejection['reason'], message: string, retryable = false): PushRejection => ({ status: 'rejected', reason, retryable, message });

/** Shown to staff, and so in our own words: Expo's messages contain the token. */
const MEANINGS: Record<string, PushRejection> = {
  DeviceNotRegistered: rejection('device_gone', 'The app is no longer on this phone, or may not show notifications there'),
  InvalidCredentials: rejection('sender_not_ready', 'The app’s keys for Apple or Google are missing or wrong at Expo. Whoever publishes the app has to correct that'),
  MismatchSenderId: rejection('sender_not_ready', 'The app was built with another Firebase project than the one Expo has the key of. Whoever publishes the app has to correct that'),
  MessageTooBig: rejection('content_rejected', 'The notification is too long'),
  MessageRateExceeded: rejection('rate_limited', 'Too many notifications to this phone at once', true),
  ExpoError: rejection('unavailable', 'Expo’s push service had a problem', true),
  ProviderError: rejection('unavailable', 'Apple’s or Google’s push service had a problem', true),
};

export const mapNotificationError = (body: ExpoErrorBody): PushRejection => {
  const code = body.details?.error ?? '';
  // Only known names: the code, too, comes from outside.
  return Object.hasOwn(MEANINGS, code) ? MEANINGS[code]! : rejection('unknown', `Expo refused the notification${/^\w{1,40}$/.test(code) ? ` (${code})` : ''}`);
};

/** A request that was refused as a whole, so that nothing of it was sent. */
export function mapRequestError(status: number, code: string | undefined): PushRejection {
  if (status === 429 || code === 'TOO_MANY_REQUESTS') return rejection('rate_limited', 'Too many notifications to Expo at once', true);
  if (status === 401 || status === 403) return rejection('unauthorized', 'Expo did not accept the server’s access token');
  if (status >= 500) return rejection('unavailable', 'Expo’s push service is not available', true);
  return rejection('unknown', `Expo refused the request (HTTP ${status})`);
}
