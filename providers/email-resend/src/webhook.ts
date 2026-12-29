import { createHmac, timingSafeEqual } from 'node:crypto';
import { bareAddress, WebhookVerificationError, type EmailEvent, type MessagingWebhookRequest } from '@openjim/provider-kit';
import { record } from './json.js';

/** Tag that carries OpenJim's message id through Resend and back in webhooks. */
export const MESSAGE_ID_TAG = 'openjim_message_id';

/** At least one base64 character: an empty key would let anyone sign. */
export const WEBHOOK_SECRET_PATTERN = /^whsec_[A-Za-z0-9+/]+={0,2}$/;

const TOLERANCE_SECONDS = 5 * 60;

function header(headers: MessagingWebhookRequest['headers'], name: string): string {
  const value = Object.entries(headers).find(([key]) => key.toLowerCase() === name)?.[1];
  return (Array.isArray(value) ? value.join(' ') : value) ?? '';
}

/** Resend signs webhooks with Svix. Throws WebhookVerificationError unless the request is authentic and recent. */
export function verifySignature(request: Pick<MessagingWebhookRequest, 'headers' | 'rawBody'>, secret: string): void {
  if (!WEBHOOK_SECRET_PATTERN.test(secret)) throw new WebhookVerificationError();
  const id = header(request.headers, 'svix-id');
  const timestamp = header(request.headers, 'svix-timestamp');
  const signatures = header(request.headers, 'svix-signature');
  if (!id || !signatures || !/^\d{1,12}$/.test(timestamp)) throw new WebhookVerificationError();
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > TOLERANCE_SECONDS) throw new WebhookVerificationError();

  const key = Buffer.from(secret.slice('whsec_'.length), 'base64');
  const expected = Buffer.from(createHmac('sha256', key).update(`${id}.${timestamp}.`).update(request.rawBody).digest('base64'));
  // Several signatures are sent while a secret is being rotated.
  const valid = signatures.split(' ').some((entry) => {
    if (!entry.startsWith('v1,')) return false;
    const given = Buffer.from(entry.slice('v1,'.length));
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
  if (!valid) throw new WebhookVerificationError();
}

const text = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined);

/** Webhooks carry tags as an object; the send request and the read API use a list of { name, value }. */
function messageIdFrom(tags: unknown): string | undefined {
  if (Array.isArray(tags)) return text(record(tags.find((tag) => record(tag).name === MESSAGE_ID_TAG)).value);
  return text(record(tags)[MESSAGE_ID_TAG]);
}

const withDetail = (detail: string | undefined) => (detail ? { detail } : {});

const addresses = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v) => typeof v === 'string').map(bareAddress) : []);

export function translateEvent(payload: unknown): EmailEvent[] {
  const { type, data: rawData } = record(payload);
  const data = record(rawData);
  const providerMessageId = text(data.email_id);
  if (!providerMessageId) return [];
  const messageId = messageIdFrom(data.tags);
  const base = { providerMessageId, ...(messageId ? { messageId } : {}) };

  switch (type) {
    case 'email.delivered':
      return [{ ...base, type: 'delivered' }];
    case 'email.bounced': {
      const bounce = record(data.bounce);
      // "Undetermined" counts as temporary: only a definite answer may block an address for good.
      return [{ ...base, type: 'bounced', permanent: text(bounce.type)?.toLowerCase() === 'permanent', ...withDetail(text(bounce.message)) }];
    }
    case 'email.suppressed':
      // On Resend's own suppression list after an earlier bounce or complaint, so every further send would be dropped too.
      return [{ ...base, type: 'bounced', permanent: true, ...withDetail(text(record(data.suppressed).message)) }];
    case 'email.complained':
      return [{ ...base, type: 'complained' }];
    case 'email.failed':
      return [{ ...base, type: 'failed', ...withDetail(text(record(data.failed).reason)) }];
    case 'email.received':
      return [
        {
          type: 'inbound',
          providerMessageId,
          from: bareAddress(text(data.from) ?? ''),
          // `received_for` holds the address it was delivered to, which a blind copy or a forward leaves out of the others.
          to: [...new Set([...addresses(data.received_for), ...addresses(data.to), ...addresses(data.cc)])],
          subject: text(data.subject) ?? '',
          attachments: Array.isArray(data.attachments) ? data.attachments.length : 0,
        },
      ];
    default:
      return [];
  }
}
