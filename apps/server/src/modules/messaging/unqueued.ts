import { sql, type AnyColumn, type SQL } from 'drizzle-orm';
import { NOTIFICATIONS, SYSTEM_TEMPLATES } from './catalogue.js';
import type { Messenger } from './messenger.js';
import { keyBeside } from './push.js';

/** An instant as `toISOString()` writes it, for keys that hold one. */
export const isoInstant = (at: AnyColumn): SQL => sql`to_char(${at} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

/** Whether a gym sends a built-in message; `loadTemplate` decides the same for one. The gyms that chose otherwise are read once, not per row. */
function isOn(orgId: AnyColumn, key: string): SQL {
  const { locked, enabledByDefault } = SYSTEM_TEMPLATES.get(key)!;
  if (locked) return sql`true`;
  return enabledByDefault
    ? sql`${orgId} not in (select org_id from message_templates where key = ${key} and not enabled)`
    : sql`${orgId} in (select org_id from message_templates where key = ${key} and enabled)`;
}

/**
 * A condition on what a message is about: whether `enqueue` would still write one with the key `<template>:<fact>`, or a
 * notification beside it. A job that finds the same bookings due run after run asks this, so that each costs it a transaction
 * once and not on every run. What was queued or skipped before stays as it is; a template switched on since, a phone
 * that has signed in since, and a fact that has changed, such as another time, are found again.
 * `personId` is whom the message is for, needed where a notification goes along.
 */
export function unqueued({ push }: Pick<Messenger, 'push'>, template: string, { orgId, personId, fact }: { orgId: AnyColumn; personId?: AnyColumn; fact: SQL }): SQL {
  const written = sql`(${isOn(orgId, template)} and not exists (select 1 from messages m where m.org_id = ${orgId} and m.idempotency_key = ${`${template}:`} || ${fact}))`;
  const notification = NOTIFICATIONS.get(template);
  const service = push.provider()?.id;
  if (!notification || !service) return written;
  if (!personId) throw new Error(`"${template}" has a notification beside it, so whom it is for has to be given`);
  // They themselves, or a guardian of the child, as `queueBeside` finds them.
  return sql`(${written} or (${isOn(orgId, notification.key)} and exists (
    select 1 from people p
    join push_devices d on d.user_id = p.user_id and d.service = ${service}
    join sessions s on s.id = d.session_id and s.expires_at > now()
    where p.org_id = ${orgId}
      and (p.id = ${personId} or exists (
        select 1 from family_members g join family_members c on c.org_id = g.org_id and c.family_id = g.family_id
        where g.org_id = p.org_id and g.person_id = p.id and g.role = 'guardian' and c.person_id = ${personId} and c.role = 'child'))
      and not exists (select 1 from messages m where m.org_id = p.org_id and m.idempotency_key = ${keyBeside(template, `${template}:`)} || ${fact} || ':' || p.user_id))))`;
}
