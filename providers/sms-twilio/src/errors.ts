import type { RejectReason, SendResult } from '@openjim/provider-kit';

/** What Twilio's REST API answers with on an error. */
export interface TwilioErrorBody {
  code?: number;
  message?: string;
}

interface Meaning {
  reason: RejectReason;
  retryable?: boolean;
  /** Shown to staff, so it says what to do about it. */
  text: string;
}

const INVALID_NUMBER = 'This is not a valid phone number';
const NOT_TEXTABLE = 'This number cannot receive texts; it may be a landline';
const SENDER_NOT_OWNED = 'The sending number does not belong to this Twilio account or cannot send texts';
const SERVICE_EMPTY = 'The Twilio messaging service has no number that can send this text';
const UNREGISTERED = 'The sending number is not registered for texting in the US (A2P 10DLC)';
const TOLL_FREE = 'The toll-free sending number has not been verified by Twilio';
const BUSY = 'Twilio is receiving messages faster than this account may send them';

/**
 * Twilio error codes that say why a text was not sent or not delivered. The
 * same codes appear in REST answers and, for problems found later, in status
 * callbacks. The SDK does not list them; see the README for what is unconfirmed.
 */
const CODES: Record<number, Meaning> = {
  // Account
  20003: { reason: 'unauthorized', text: 'Twilio did not accept the account SID and auth token' },
  20005: { reason: 'unauthorized', text: 'The Twilio account is not active' },
  20008: { reason: 'unauthorized', text: 'These are Twilio test credentials, which cannot be used here' },
  30002: { reason: 'unauthorized', text: 'The Twilio account is suspended' },

  // Volume
  14107: { reason: 'rate_limited', retryable: true, text: BUSY },
  20429: { reason: 'rate_limited', retryable: true, text: BUSY },
  21611: { reason: 'rate_limited', retryable: true, text: 'Too many texts are already waiting to be sent from this number' },
  30001: { reason: 'rate_limited', retryable: true, text: 'Too many texts were already waiting to be sent from this number' },
  63038: { reason: 'rate_limited', retryable: true, text: 'The Twilio account has reached its daily message limit' },

  // Recipient
  21211: { reason: 'invalid_recipient', text: INVALID_NUMBER },
  21614: { reason: 'invalid_recipient', text: NOT_TEXTABLE },
  21635: { reason: 'invalid_recipient', text: NOT_TEXTABLE },
  30006: { reason: 'invalid_recipient', text: 'This number is a landline or its carrier cannot be reached by text' },
  21610: { reason: 'recipient_suppressed', text: 'This person replied STOP. They must text START to the sending number to receive texts again' },
  30003: { reason: 'unavailable', text: 'The phone is switched off or out of reach' },
  30005: { reason: 'unavailable', text: 'The number is unknown to its carrier, or the phone cannot be reached' },

  // Sender
  21212: { reason: 'sender_not_ready', text: 'The sending number is not valid' },
  21408: { reason: 'sender_not_ready', text: 'Texting this country is turned off in Twilio, under Messaging geographic permissions' },
  21603: { reason: 'sender_not_ready', text: 'No sending number is set' },
  21606: { reason: 'sender_not_ready', text: SENDER_NOT_OWNED },
  21608: { reason: 'sender_not_ready', text: 'A Twilio trial account can only text numbers verified in Twilio. Upgrade the account to text members' },
  // About the pair of numbers, not the recipient alone: another sender may well reach them.
  21612: { reason: 'sender_not_ready', text: 'Twilio cannot reach this number from the sending number' },
  21659: { reason: 'sender_not_ready', text: SENDER_NOT_OWNED },
  21660: { reason: 'sender_not_ready', text: SENDER_NOT_OWNED },
  21701: { reason: 'sender_not_ready', text: 'The Twilio messaging service does not exist' },
  21703: { reason: 'sender_not_ready', text: SERVICE_EMPTY },
  21704: { reason: 'sender_not_ready', text: SERVICE_EMPTY },
  21705: { reason: 'sender_not_ready', text: 'The Twilio messaging service SID is not valid' },
  30032: { reason: 'sender_not_ready', text: TOLL_FREE },
  30034: { reason: 'sender_not_ready', text: UNREGISTERED },

  // Content
  21602: { reason: 'content_rejected', text: 'The text is empty' },
  21617: { reason: 'content_rejected', text: 'The text is longer than the 1,600 characters Twilio accepts' },
  30004: { reason: 'content_rejected', text: 'The message was blocked by the carrier or the recipient' },
  30007: { reason: 'content_rejected', text: 'The carrier filtered the message as unwanted' },

  21609: { reason: 'unknown', text: 'Twilio did not accept the delivery report address. The server needs a public https address' },
};

/** The number itself can never receive a text. */
const PERMANENT = new Set([21211, 21614, 21635, 30006]);

export const isPermanentFailure = (code: number | undefined): boolean => code !== undefined && PERMANENT.has(code);

/**
 * "Unknown destination handset" usually means a number out of service, but
 * carriers also report it for phones that are off, so one report is not proof.
 */
export const isSoftBounce = (code: number | undefined): boolean => code === 30005;

export function describeCode(code: number | undefined, fallback?: string): string {
  if (code === undefined) return fallback || 'Twilio gave no reason';
  const text = CODES[code]?.text ?? fallback;
  return text ? `${text} (Twilio error ${code})` : `Twilio error ${code}`;
}

/**
 * Translate an HTTP 4xx answer: Twilio read the request and refused it, so
 * nothing was sent. Not for 5xx, which leaves the outcome open.
 */
export function mapSendError(status: number, body: TwilioErrorBody): Extract<SendResult, { status: 'rejected' }> {
  const known = body.code === undefined ? undefined : CODES[body.code];
  if (known) return { status: 'rejected', reason: known.reason, retryable: known.retryable ?? false, message: describeCode(body.code) };
  if (status === 429) return { status: 'rejected', reason: 'rate_limited', retryable: true, message: describeCode(body.code, BUSY) };
  if (status === 401 || status === 403) {
    // Twilio's own wording is left out: an authentication error may repeat what was sent.
    return { status: 'rejected', reason: 'unauthorized', retryable: false, message: describeCode(body.code, CODES[20003]!.text) };
  }
  if (status === 404) {
    return { status: 'rejected', reason: 'unauthorized', retryable: false, message: describeCode(body.code, 'Twilio does not know this account SID') };
  }
  return {
    status: 'rejected',
    reason: 'unknown',
    retryable: false,
    message: describeCode(body.code, body.message || `Twilio refused the message (HTTP ${status})`),
  };
}
