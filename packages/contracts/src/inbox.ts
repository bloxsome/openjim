import { z } from 'zod';
import { MessageStatus } from './messaging.js';
import { PersonStatus } from './people.js';
import { id, NamedRef, page } from './primitives.js';

/** Conversations between a gym and the people who write to it. */

const isoDateTime = z.iso.datetime();

/** `app` is the member app and the member page. */
export const InboxChannel = z.enum(['email', 'sms', 'app']);
const words = z.string().trim().min(1, 'Write a message').max(5000);

export const ConversationSummary = z.object({
  id,
  /** Null for a number nobody at the gym is known by yet. */
  person: NamedRef.extend({ status: PersonStatus }).nullable(),
  /** The number, when there is no person. */
  phone: z.string().nullable(),
  status: z.enum(['open', 'done']),
  /** Has a message that nobody who may answer has seen. */
  unread: z.boolean(),
  assignedTo: z.object({ userId: id, name: z.string() }).nullable(),
  lastMessageAt: isoDateTime.nullable(),
  last: z.object({ fromGym: z.boolean(), channel: InboxChannel, excerpt: z.string() }).nullable(),
});

export const ListConversationsQuery = z.object({
  status: z.enum(['open', 'done', 'all']).default('open'),
  unread: z.enum(['true']).optional(),
  assigned: z.union([z.enum(['me', 'none']), id]).optional(),
  /** Finds names, addresses, phone numbers and words in messages. */
  q: z.string().trim().max(100).optional(),
  ...page,
});

export const ThreadItem = z.object({
  id,
  /** `automatic`: sent by OpenJim or as a broadcast, not written for this person. Only its title is given. */
  kind: z.enum(['message', 'automatic']),
  fromGym: z.boolean(),
  channel: InboxChannel,
  at: isoDateTime,
  /** The staff member, or whoever wrote it in the app. */
  by: z.string().nullable(),
  subject: z.string().nullable(),
  /** Plain text. Whatever somebody sent in is theirs, so show it as text only. Null for automatic messages. */
  body: z.string().nullable(),
  /** The number or email address on the other side. */
  address: z.string().nullable(),
  /** An email from an address that is not on the person's profile: anybody can have sent it. */
  otherAddress: z.boolean(),
  /** Files that came with it. OpenJim does not keep them. */
  attachments: z.number().int(),
  /** Something staff should know about it. */
  note: z.string().nullable(),
  /** What became of an email or text of the gym. */
  delivery: z
    .object({
      messageId: id,
      status: MessageStatus,
      detail: z.string().nullable(),
      sendAfter: isoDateTime,
    })
    .nullable(),
  /** Whether an answer in the app has been read. Null for everything else. */
  read: z.boolean().nullable(),
});

export const Thread = z.object({
  /** Oldest first. */
  items: z.array(ThreadItem),
  /** Whether there are older ones. */
  more: z.boolean(),
});
export const ThreadQuery = z.object({
  /** The oldest item shown: gives those before it. */
  before: id.optional(),
});

export const ReplyChannel = z.object({
  channel: InboxChannel,
  /** Who gets it: a guardian for a child. */
  to: z.string().nullable(),
  address: z.string().nullable(),
  /** Why it cannot be used, in words. Null when it can. */
  reason: z.string().nullable(),
});

export const Conversation = ConversationSummary.extend({
  channels: z.array(ReplyChannel),
  /** Set during the gym's quiet hours: when they end. */
  quietUntil: isoDateTime.nullable(),
  /** The subject an email answer gets unless another is given. */
  emailSubject: z.string(),
  /** A number in this conversation that others at the gym have too, so any of them may have written. */
  sharedNumbers: z.array(z.object({ phone: z.string(), people: z.array(NamedRef) })),
  /** Numbers staff linked to this person, which are not on the profile. */
  linkedNumbers: z.array(z.string()),
  /** Messages that came in faster than the gym could want, and were not kept. */
  dropped: z.number().int(),
  /** The latest message in it, to be sent with an answer. */
  latestId: id.nullable(),
  thread: Thread,
});

export const ReplyBody = z.object({
  /** Made up by the client; sending the same id twice sends one answer. */
  requestId: id,
  channel: InboxChannel,
  /** Email only. */
  subject: z.string().trim().min(1).max(250).optional(),
  body: words,
  /** `latestId` as it was when this was written. If a colleague has answered since, the answer is refused. */
  seen: id.nullable(),
  /** Needed for a text during quiet hours: send it all the same, or let it wait until they end. */
  quietHours: z.enum(['send', 'wait']).optional(),
});

export const UpdateConversationBody = z.object({
  status: z.enum(['open', 'done']).optional(),
  assignedTo: id.nullable().optional(),
  /** Puts it back among the unread. */
  unread: z.literal(true).optional(),
});

/** The latest message on the screen. Later ones stay unread. */
export const ReadConversationBody = z.object({ upTo: id });

export const LinkConversationBody = z.object({
  personId: id,
  /** Put the number on the person's profile, in place of any other. */
  savePhone: z.boolean().default(false),
});
export const UnlinkNumberBody = z.object({ phone: z.string().max(20) });
export const ConversationLeadBody = z.object({ firstName: z.string().trim().min(1).max(80), lastName: z.string().trim().min(1).max(80), email: z.email().max(254).optional() });

export const ConversationRef = z.object({ id });

/** What the inbox needs besides the conversations. */
export const Inbox = z.object({
  /** Conversations with something unread. */
  unread: z.number().int(),
  /** Staff who may answer. */
  staff: z.array(z.object({ userId: id, name: z.string() })),
  /** Whether the caller gets an email about new messages. */
  emailMe: z.boolean(),
  /** Whether members can write in the app. */
  memberMessages: z.boolean(),
});
export const InboxNotices = z.object({ emailMe: z.boolean() });

// For members -----------------------------------------------------------------

export const MyMessage = z.object({
  id,
  fromGym: z.boolean(),
  /** Another guardian, if one of them wrote it. */
  by: z.string().nullable(),
  body: z.string(),
  at: isoDateTime,
});
export const MyConversation = z.object({
  /** Whether the gym takes messages here. What was written before can be read either way. */
  open: z.boolean(),
  unread: z.boolean(),
  /** Oldest first. */
  messages: z.array(MyMessage),
  more: z.boolean(),
});
export const MyConversationState = z.object({
  open: z.boolean(),
  unread: z.boolean(),
  /** Whether anything has been written. */
  started: z.boolean(),
});
export const WriteToGymBody = z.object({ requestId: id, body: z.string().trim().min(1, 'Write a message').max(2000) });
