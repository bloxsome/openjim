import { z } from 'zod';
import { PersonStatus } from './people.js';
import { brandColor, credentialFields, id, localTime, page, providerCredentials } from './primitives.js';
import { PUSH_KINDS } from './push.js';

// Messaging -----------------------------------------------------------------

/** What staff can write on. */
export const MessageChannel = z.enum(['email', 'sms']);
/** What a message can go out on: notifications in the app are only sent by OpenJim itself. */
export const DeliveryChannel = z.enum(['email', 'sms', 'push']);
export const MessageCategory = z.enum(['transactional', 'marketing']);
export const MessageStatus = z.enum(['queued', 'sending', 'sent', 'delivered', 'bounced', 'complained', 'failed', 'skipped', 'canceled']);

export const Message = z.object({
  id,
  personId: id.nullable(),
  channel: DeliveryChannel,
  category: MessageCategory,
  /** The built-in template it came from, if any. */
  templateKey: z.string().nullable(),
  /** The address it goes to. For a notification, words saying that it goes to the app. */
  recipient: z.string(),
  recipientName: z.string().nullable(),
  subject: z.string().nullable(),
  /** The first words of the text. Null when the message carried a sign-in link. */
  excerpt: z.string().nullable(),
  status: MessageStatus,
  /** Why it was skipped or failed, in words staff can act on. */
  detail: z.string().nullable(),
  createdAt: z.iso.datetime(),
  /** While queued: the earliest it will go out. */
  sendAfter: z.iso.datetime(),
  sentAt: z.iso.datetime().nullable(),
});

export const MessageDetail = Message.extend({
  /** Null when the message carried a sign-in link, which staff may not see. */
  bodyText: z.string().nullable(),
  bodyHtml: z.string().nullable(),
});

export const ListMessagesQuery = z.object({
  personId: id.optional(),
  broadcastId: id.optional(),
  automationId: id.optional(),
  channel: DeliveryChannel.optional(),
  status: MessageStatus.optional(),
  ...page,
});

const templateText = {
  /** The title of a notification; texts have none. */
  subject: z.string().max(250).optional(),
  body: z.string().min(1).max(20_000),
};

export const MessageTemplate = z.object({
  /** Null for a built-in template the gym has not changed. */
  id: id.nullable(),
  /** Set for built-in templates. */
  key: z.string().nullable(),
  name: z.string(),
  /** When a built-in template goes out. */
  description: z.string().nullable(),
  channel: DeliveryChannel,
  category: MessageCategory,
  subject: z.string().nullable(),
  body: z.string(),
  enabled: z.boolean(),
  /** Cannot be switched off. */
  locked: z.boolean(),
  /** A built-in template whose text the gym has changed. */
  customized: z.boolean(),
  /** Merge fields it may use, e.g. "person.firstName", written {{person.firstName}}. */
  fields: z.array(z.string()),
});

export const CreateTemplateBody = z.object({ name: z.string().min(1).max(120), channel: MessageChannel, category: MessageCategory, ...templateText });
export const UpdateTemplateBody = z.object({
  name: z.string().min(1).max(120).optional(),
  subject: templateText.subject,
  body: templateText.body.optional(),
  enabled: z.boolean().optional(),
});

export const PreviewMessageBody = z.object({
  channel: DeliveryChannel,
  category: MessageCategory,
  /** Key of the built-in template being edited; decides which merge fields are allowed. */
  templateKey: z.string().max(80).optional(),
  ...templateText,
});
export const MessagePreview = z.object({
  subject: z.string().nullable(),
  text: z.string(),
  html: z.string().nullable(),
  /** How many texts a carrier would bill for. Null for email. */
  smsSegments: z.number().int().nullable(),
});

/** Send to one person: one of the gym's own templates, or text written for this message. */
export const SendMessageBody = z.object({
  /** Made up by the client; sending the same id twice sends one message. */
  requestId: id,
  templateId: id.optional(),
  message: z.object({ channel: MessageChannel, ...templateText }).optional(),
});

export const TestMessageBody = PreviewMessageBody.extend({
  channel: MessageChannel,
  /** Where to send it. Defaults to the caller's own email address. */
  to: z.string().min(3).max(254).optional(),
});

const messagingSettings = {
  /** The address email comes from. Needed once the gym uses its own email account. */
  emailFrom: z.email().max(254).nullable(),
  /** Shown as the sender's name; the gym's name when null. */
  senderName: z.string().min(1).max(80).nullable(),
  replyTo: z.email().max(254).nullable(),
  /** Printed in marketing email, which cannot be sent without it. */
  postalAddress: z.string().min(1).max(300).nullable(),
  quietStart: localTime,
  quietEnd: localTime,
  /** Calling code assumed for phone numbers written without one, e.g. "1" or "44". */
  countryCode: z.string().regex(/^[1-9]\d{0,2}$/),
  /** Whether members can write to the gym in the app and on the member page. */
  memberMessages: z.boolean(),
  /** A domain whose email the gym's own provider takes in. Answers to what staff write then arrive in the inbox. */
  emailReplyDomain: z
    .string()
    .trim()
    .toLowerCase()
    .max(200)
    .regex(/^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/, 'Enter a domain, such as replies.yourgym.com')
    .nullable(),
};

export const MessagingChannelStatus = z.object({
  /** The gym's own provider, or null when it uses the server's shared sender. */
  provider: z.string().nullable(),
  /** Whether messages can go out on this channel at all, by either route. */
  ready: z.boolean(),
  /** Whether marketing can go out: needs the gym's own account unless the server allows it on the shared sender. */
  marketingReady: z.boolean(),
  /** What is missing for marketing, in words. Null when ready. */
  marketingDetail: z.string().nullable(),
  /** The address to register at the gym's own provider. Null on the shared sender. */
  webhookUrl: z.string().nullable(),
});

export const MessagingSettings = z.object({
  ...messagingSettings,
  email: MessagingChannelStatus,
  sms: MessagingChannelStatus,
  /** Whether answers to email from staff arrive in the inbox; otherwise they go to `replyTo`. */
  emailRepliesToInbox: z.boolean(),
});
export const UpdateMessagingSettingsBody = z.object(messagingSettings).partial();

export const MessagingProviderInfo = z.object({
  id: z.string(),
  displayName: z.string(),
  channel: MessageChannel,
  credentialFields: credentialFields,
  connected: z.boolean(),
  /** False when the server has no SECRETS_KEY, so keys cannot be stored. */
  connectable: z.boolean(),
  /** Register this at the provider first: some issue the signing secret asked for above only then. */
  webhookUrl: z.string(),
});

export const SetMessagingProviderBody = z.object({
  /** Null goes back to the server's shared sender. */
  provider: z.string().min(1).max(40).nullable(),
  /** Write-only. Omit to keep the keys already stored. */
  credentials: providerCredentials.optional(),
});

/** What someone agrees to receive. Email about their own bookings and payments always goes. */
export const MessagePreferences = z.object({
  marketingEmail: z.boolean(),
  marketingSms: z.boolean(),
  /** Texts about bookings and payments. */
  serviceSms: z.boolean(),
});
export const UpdateMessagePreferencesBody = MessagePreferences.partial();

const switches = <K extends string>(kinds: Record<K, unknown>) => z.object(Object.fromEntries(Object.keys(kinds).map((k) => [k, z.boolean()])) as Record<K, z.ZodBoolean>);

/** Which notifications an account wants on its phones, as a member of a gym and as one of its staff. */
export const MemberPushPreferences = switches(PUSH_KINDS.member);
export const StaffPushPreferences = switches(PUSH_KINDS.staff);

/** The phone that a session is signed in on. */
export const MyDevice = z.object({
  /** The push service this server uses, which says what kind of token it needs. Null when it sends no notifications. */
  service: z.string().nullable(),
  registered: z.boolean(),
});
export const RegisterDeviceBody = z.object({
  service: z.string().min(1).max(40),
  /** Write-only: whoever has it can write to that phone. */
  token: z.string().min(1).max(300),
  platform: z.enum(['ios', 'android', 'web']),
});

export const PersonMessaging = MessagePreferences.extend({
  /** Addresses that will not be used, and why. */
  blocked: z.array(z.object({ channel: MessageChannel, address: z.string(), reason: z.enum(['bounce', 'complaint', 'stop', 'manual']) })),
});

export const UnsubscribeInfo = z.object({ orgName: z.string(), brandColor, channel: MessageChannel, subscribed: z.boolean() });

// Broadcasts ----------------------------------------------------------------

/** Which people. Every condition given must hold; none means everyone. */
export const AudienceFilter = z.object({
  personStatus: z.array(PersonStatus).max(3).optional(),
  /** Holds an active or past-due membership or pack of one of these plans. */
  planIds: z.array(id).max(50).optional(),
  /** Has not checked in for at least this many days (or never). */
  noCheckinDays: z.number().int().min(1).max(3650).optional(),
  /** Has checked in within this many days. */
  checkedInWithinDays: z.number().int().min(1).max(3650).optional(),
});

export const AudienceBody = z.object({ channel: MessageChannel, filter: AudienceFilter });
export const Audience = z.object({
  /** People who match the filter. */
  total: z.number().int(),
  /** Of those, how many can be sent marketing on this channel now. */
  reachable: z.number().int(),
  skipped: z.array(z.object({ reason: z.string(), count: z.number().int() })),
  sample: z.array(z.object({ personId: id, name: z.string() })),
});

export const CreateBroadcastBody = z.object({
  /** Made up by the client; repeating it returns the broadcast already created. */
  requestId: id,
  name: z.string().min(1).max(120),
  filter: AudienceFilter,
  templateId: id.optional(),
  message: z.object({ channel: MessageChannel, ...templateText }).optional(),
});

export const MessageCounts = z.object({
  /** Waiting or being sent. */
  pending: z.number().int(),
  /** Accepted by the provider, delivered or not yet reported. */
  sent: z.number().int(),
  delivered: z.number().int(),
  /** Failed, bounced or reported as spam. */
  failed: z.number().int(),
  skipped: z.number().int(),
  canceled: z.number().int(),
});

export const Broadcast = z.object({
  id,
  name: z.string(),
  channel: MessageChannel,
  subject: z.string().nullable(),
  body: z.string(),
  filter: AudienceFilter,
  /** preparing: messages are still being written. canceled: what had not gone out was stopped. */
  status: z.enum(['preparing', 'sending', 'done', 'canceled']),
  createdAt: z.iso.datetime(),
  counts: MessageCounts,
  skipReasons: z.array(z.object({ reason: z.string(), count: z.number().int() })),
});

// Automations ---------------------------------------------------------------

/** What starts an automation for a person. */
export const AutomationTrigger = z.discriminatedUnion('type', [
  z.object({ type: z.literal('lead_created') }),
  /** Someone becomes a member: created as active, or a lead turned active. */
  z.object({ type: z.literal('member_joined') }),
  z.object({ type: z.literal('membership_started') }),
  /** Canceled or expired with no other membership left. */
  z.object({ type: z.literal('membership_ended') }),
  z.object({ type: z.literal('first_checkin') }),
  /** An active member's last check-in was this many days ago. Once per lapse. */
  z.object({ type: z.literal('no_checkin'), days: z.number().int().min(1).max(365) }),
  /** A pack drops to this many credits. Once per pack. */
  z.object({ type: z.literal('credits_left'), credits: z.number().int().min(0).max(50) }),
]);

/** Checked when someone enters and again before every step; when they no longer hold, the person leaves. */
export const AutomationConditions = z.object({
  personStatus: z.array(PersonStatus).max(3).optional(),
  planIds: z.array(id).max(50).optional(),
});

export const AutomationStep = z.object({
  /** Wait after the previous step, or after the trigger for the first one. */
  delayHours: z.number().int().min(0).max(24 * 365),
  /** One of the gym's own templates; its channel and category apply. */
  templateId: id,
});

export const Automation = z.object({
  id,
  name: z.string(),
  status: z.enum(['active', 'paused']),
  trigger: AutomationTrigger,
  conditions: AutomationConditions,
  steps: z.array(AutomationStep),
  createdAt: z.iso.datetime(),
  /** People in it now, and people who have been through it. */
  runs: z.object({ active: z.number().int(), finished: z.number().int() }),
  counts: MessageCounts,
});

const automationFields = {
  name: z.string().min(1).max(120),
  trigger: AutomationTrigger,
  conditions: AutomationConditions,
  steps: z.array(AutomationStep).min(1).max(20),
};
/** New automations start paused. */
export const CreateAutomationBody = z.object(automationFields);
export const UpdateAutomationBody = z.object({ ...automationFields, status: z.enum(['active', 'paused']) }).partial();

export const AutomationPreset = z.object({ key: z.string(), name: z.string(), description: z.string() });
export const CreateFromPresetBody = z.object({ preset: z.string().min(1).max(60) });

export const AutomationDryRunBody = z.object({ trigger: AutomationTrigger, conditions: AutomationConditions });
export const AutomationDryRun = z.object({
  /** How many people would have entered in the last 30 days, or for no_checkin would enter if it were switched on now. */
  total: z.number().int(),
  basis: z.enum(['last_30_days', 'now']),
  sample: z.array(z.object({ personId: id, name: z.string() })),
});

export const AutomationRun = z.object({
  id,
  personId: id,
  personName: z.string(),
  status: z.enum(['active', 'finished', 'stopped']),
  /** Why it stopped early, e.g. the conditions no longer held. */
  detail: z.string().nullable(),
  stepsDone: z.number().int(),
  /** When the next step is due; null when over. */
  nextStepAt: z.iso.datetime().nullable(),
  startedAt: z.iso.datetime(),
});
