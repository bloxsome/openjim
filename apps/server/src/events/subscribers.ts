import type { DomainEvent, EventType } from '@openjim/contracts';
import type { Config } from '../config.js';
import type { Database } from '../db/client.js';
import { appointmentMessages } from '../modules/appointments/messages.js';
import { membershipMessages } from '../modules/billing/membership-messages.js';
import { coachMessages } from '../modules/coaching/messages.js';
import { commerceSubscriber } from '../modules/commerce/sync.js';
import { inboxMessages } from '../modules/inbox/notices.js';
import { enquiryMessages } from '../modules/leads/enquiry-messages.js';
import { automationSubscriber } from '../modules/messaging/automations.js';
import { broadcastSubscriber } from '../modules/messaging/broadcasts.js';
import type { Messenger } from '../modules/messaging/messenger.js';
import { systemMessages } from '../modules/messaging/system-messages.js';

export interface EventSubscriber {
  /** Stable name; becomes the job queue name, so renaming orphans queued jobs. */
  name: string;
  /** Event types to receive. */
  events: EventType[];
  /** Must be idempotent on event.id: delivery is at-least-once. */
  handle(event: DomainEvent): Promise<void>;
}

export const wants = (subscriber: EventSubscriber, type: EventType): boolean => subscriber.events.includes(type);

export interface SubscriberDeps {
  db: Database;
  config: Config;
  messenger: Messenger;
}

/**
 * Modules add their subscribers here as they land: the automation engine,
 * outbound webhooks, reporting read models, real-time channels.
 */
export function builtInSubscribers(deps: SubscriberDeps): EventSubscriber[] {
  return [
    broadcastSubscriber(deps),
    automationSubscriber(deps),
    systemMessages(deps),
    coachMessages(deps),
    enquiryMessages(deps),
    inboxMessages(deps),
    appointmentMessages(deps),
    commerceSubscriber(deps),
    membershipMessages(deps),
  ];
}
