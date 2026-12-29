import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  isE164,
  type DeliveryEvent,
  type EmailEvent,
  type EmailInput,
  type EmailProvider,
  type InboundEmail,
  type InboundEmailText,
  type MessagingAccountRef,
  type MessagingWebhookRequest,
  type SendResult,
  type SmsEvent,
  type SmsInput,
  type SmsProvider,
} from './messaging.js';
import { WebhookVerificationError } from './payments.js';

export interface FakeSent<T> {
  account: MessagingAccountRef;
  input: T;
  providerMessageId: string;
  at: Date;
}

/**
 * Shared behavior of the in-memory providers. The recipient chooses the
 * outcome: an email's local part, or a phone number's last four digits.
 *
 *   reject@…       …0001   refused for good (invalid recipient)
 *   busy@…         …0002   refused, worth retrying (rate limited)
 *   lost@…         …0003   throws: the outcome is unknown
 *   anything else          accepted
 *
 * Bounces and complaints arrive by webhook at real providers, so they are
 * produced with signWebhook.
 */
type Outcome = 'ok' | 'reject' | 'busy' | 'lost';

class FakeTransport<T extends { messageId: string }> {
  readonly sent: FakeSent<T>[] = [];
  private readonly byMessageId = new Map<string, SendResult>();

  constructor(
    private readonly prefix: string,
    private readonly secret: string,
    /** Oldest messages are dropped past this, so a development server does not grow forever. */
    private readonly keep = 500,
  ) {}

  async send(account: MessagingAccountRef, input: T, outcome: Outcome): Promise<SendResult> {
    const earlier = this.byMessageId.get(input.messageId);
    if (earlier) return earlier;
    if (outcome === 'reject') return { status: 'rejected', reason: 'invalid_recipient', retryable: false, message: 'No such recipient' };
    if (outcome === 'busy') return { status: 'rejected', reason: 'rate_limited', retryable: true, message: 'Too many messages' };
    if (outcome === 'lost') throw new Error('Connection lost before the provider answered');
    const result: SendResult = { status: 'accepted', providerMessageId: `${this.prefix}_${input.messageId}` };
    this.byMessageId.set(input.messageId, result);
    this.sent.push({ account, input, providerMessageId: result.providerMessageId, at: new Date() });
    while (this.sent.length > this.keep) this.byMessageId.delete(this.sent.shift()!.input.messageId);
    return result;
  }

  private signature(body: Buffer): string {
    return createHmac('sha256', this.secret).update(body).digest('hex');
  }

  sign(events: unknown[], orgId: string | null): MessagingWebhookRequest {
    const rawBody = Buffer.from(JSON.stringify({ events }));
    return { orgId, url: 'http://localhost/webhook', headers: { 'x-fake-signature': this.signature(rawBody) }, rawBody };
  }

  parse<E>(request: MessagingWebhookRequest): E[] {
    const given = Buffer.from(String(request.headers['x-fake-signature'] ?? ''));
    const expected = Buffer.from(this.signature(request.rawBody));
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw new WebhookVerificationError();
    return (JSON.parse(request.rawBody.toString('utf8')) as { events: E[] }).events;
  }
}

export type FakeReceivedEmail = InboundEmail & { content: InboundEmailText };

/** Keeps emails in memory instead of sending them. For development and tests. */
export class FakeEmailProvider implements EmailProvider {
  readonly id: string = 'fake-email';
  readonly displayName: string = 'Fake email (development only)';
  readonly channel = 'email';
  readonly capabilities = { idempotentSends: true, attachments: true, deliveryEvents: true, inbound: true };
  private readonly transport: FakeTransport<EmailInput>;
  private readonly received = new Map<string, InboundEmailText>();

  constructor(secret = 'fake-email-secret') {
    this.transport = new FakeTransport('em', secret);
  }

  get sent(): readonly FakeSent<EmailInput>[] {
    return this.transport.sent;
  }

  send(account: MessagingAccountRef, input: EmailInput): Promise<SendResult> {
    const local = input.to.address.split('@')[0]!;
    return this.transport.send(account, input, local === 'reject' || local === 'busy' || local === 'lost' ? local : 'ok');
  }

  /** An email's text travels in its webhook, as there is nowhere to keep it for a server in another process. */
  signWebhook(events: Array<DeliveryEvent | FakeReceivedEmail>, orgId: string | null = null): MessagingWebhookRequest {
    return this.transport.sign(events, orgId);
  }

  async parseWebhook(request: MessagingWebhookRequest): Promise<EmailEvent[]> {
    return this.transport.parse<DeliveryEvent | FakeReceivedEmail>(request).map((event) => {
      if (event.type !== 'inbound') return event;
      const { content, ...email } = event;
      this.received.set(email.providerMessageId, content);
      return email;
    });
  }

  async readInbound(_account: MessagingAccountRef, providerMessageId: string): Promise<InboundEmailText> {
    const content = this.received.get(providerMessageId);
    if (!content) throw new Error('No such email');
    return content;
  }
}

/** Keeps text messages in memory. Like many SMS services, it does not promise idempotent sends. */
export class FakeSmsProvider implements SmsProvider {
  readonly id: string = 'fake-sms';
  readonly displayName: string = 'Fake SMS (development only)';
  readonly channel = 'sms';
  readonly capabilities = { idempotentSends: false, deliveryEvents: true, inbound: true };
  private readonly transport: FakeTransport<SmsInput>;

  constructor(secret = 'fake-sms-secret') {
    this.transport = new FakeTransport('sms', secret);
  }

  get sent(): readonly FakeSent<SmsInput>[] {
    return this.transport.sent;
  }

  async send(account: MessagingAccountRef, input: SmsInput): Promise<SendResult> {
    if (!isE164(input.to)) return { status: 'rejected', reason: 'invalid_recipient', retryable: false, message: 'Not a valid phone number' };
    const outcome = ({ '0001': 'reject', '0002': 'busy', '0003': 'lost' } as Record<string, Outcome>)[input.to.slice(-4)] ?? 'ok';
    return this.transport.send(account, input, outcome);
  }

  signWebhook(events: SmsEvent[], orgId: string | null = null): MessagingWebhookRequest {
    return this.transport.sign(events, orgId);
  }

  async parseWebhook(request: MessagingWebhookRequest): Promise<SmsEvent[]> {
    return this.transport.parse<SmsEvent>(request);
  }
}
