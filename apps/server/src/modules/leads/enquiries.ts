import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { api } from '@openjim/contracts';
import { and, eq, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { Tx } from '../../db/client.js';
import { leadSettings, people, personActivities } from '../../db/schema.js';
import { emit } from '../../events/outbox.js';
import { badRequest, HttpError, notFound } from '../../lib/errors.js';
import { assertSameRequest, requestHash } from '../../lib/requests.js';
import { localDate } from '../../lib/time.js';
import type { Messenger } from '../messaging/messenger.js';
import { orgTimezone } from '../timezone.js';
import { leadCreated, setStage, type PersonRow } from './pipeline.js';

/**
 * The public enquiry form. Anyone can send it, in anyone's name, so it only
 * ever adds: a new lead, or a line on the timeline of someone the gym knows.
 */

type Enquiry = z.infer<typeof api.EnquiryBody>;

/** Nobody fills in the form faster than this. */
export const MIN_FORM_SECONDS = 3;
const MAX_FORM_AGE_MS = 24 * 3_600_000;
/** Per gym. Each enquiry can send an email to an address nobody has checked, whatever network it comes from. */
const MAX_PER_HOUR = 30;
const MAX_PER_DAY = 100;

// The form's token --------------------------------------------------------------

const signature = (secret: string, payload: string) => createHmac('sha256', secret).update(payload).digest('base64url');

export function issueFormToken(secret: string, now: Date): string {
  const payload = `${now.getTime()}.${randomUUID()}`;
  return `${payload}.${signature(secret, payload)}`;
}

/** Check a token and return its id, which becomes the enquiry's: a form can be sent once. */
function readFormToken(secret: string, token: string, now: Date): string {
  const [issuedAt = '', formId = '', given = ''] = token.split('.');
  const expected = Buffer.from(signature(secret, `${issuedAt}.${formId}`));
  const actual = Buffer.from(given);
  const age = now.getTime() - Number(issuedAt);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected) || age > MAX_FORM_AGE_MS) {
    throw new HttpError(409, 'form_expired', 'This form has been open for too long. Reload the page and send it again.');
  }
  if (age < MIN_FORM_SECONDS * 1000) throw new HttpError(409, 'form_too_fast', 'Please wait a moment and send it again.');
  return formId;
}

// Receiving ---------------------------------------------------------------------

/** Text from the address of a page: short and on one line. */
const tidy = (text: string | undefined, max = 60): string | undefined =>
  text
    ?.replace(/[\p{C}\s]+/gu, ' ')
    .trim()
    .slice(0, max)
    .trim() || undefined;

function referrerOf(url: string | undefined): string | undefined {
  if (!url || !URL.canParse(url)) return undefined;
  const { protocol, host, pathname } = new URL(url);
  return /^https?:$/.test(protocol) ? tidy(`${host}${pathname}`, 200) : undefined;
}

async function assertBelowLimits(tx: Tx): Promise<void> {
  const [row] = await tx
    .select({
      day: sql<number>`count(*)::int`,
      hour: sql<number>`(count(*) filter (where ${personActivities.createdAt} > now() - interval '1 hour'))::int`,
    })
    .from(personActivities)
    .where(and(eq(personActivities.kind, 'enquiry'), sql`${personActivities.createdAt} > now() - interval '1 day'`));
  if (row!.hour >= MAX_PER_HOUR || row!.day >= MAX_PER_DAY) {
    throw new HttpError(429, 'rate_limited', 'We cannot take more enquiries right now. Try again later or contact the gym directly.');
  }
}

const byEmail = async (tx: Tx, email: string): Promise<PersonRow | undefined> =>
  (await tx.select().from(people).where(sql`lower(${people.email}) = lower(${email})`).for('update'))[0];

async function addLead(tx: Tx, messenger: Messenger, orgId: string, enquiry: Enquiry): Promise<PersonRow | undefined> {
  const { firstName, lastName, email, phone, marketingOptIn } = enquiry;
  const campaign = {
    medium: tidy(enquiry.medium),
    campaign: tidy(enquiry.campaign),
    term: tidy(enquiry.term),
    content: tidy(enquiry.content),
    referrer: referrerOf(enquiry.referrer),
  };
  const [person] = await tx
    .insert(people)
    .values({
      orgId,
      firstName,
      lastName,
      email,
      phone: phone ?? null,
      status: 'lead',
      leadSource: tidy(enquiry.source) ?? 'Enquiry form',
      leadCampaign: Object.values(campaign).some(Boolean) ? campaign : null,
    })
    // Staff may be adding the same person at this moment.
    .onConflictDoNothing()
    .returning();
  if (!person) return undefined;
  await emit(tx, orgId, 'person.created', { personId: person.id, status: 'lead' });
  await leadCreated(tx, person);
  // Not ticking the box is not a refusal, so only a yes is recorded.
  if (marketingOptIn) {
    const yes = { category: 'marketing', granted: true } as const;
    await messenger.setConsent(tx, orgId, person.id, [{ channel: 'email', ...yes }, ...(phone ? [{ channel: 'sms' as const, ...yes }] : [])], 'enquiry');
  }
  return person;
}

/** Says nothing about who is known: only whoever holds the token can have sent the first one. */
const sentBefore = () => new HttpError(409, 'already_sent', 'We already received this form, with different details. To send it again as it is now, open the form anew');

/** Take an enquiry. The caller answers the same whatever happens here, so that nobody can ask who is known to the gym. */
export async function receiveEnquiry(tx: Tx, messenger: Messenger, orgId: string, body: Enquiry, now: Date): Promise<void> {
  // The lock also makes enquiries to one gym take turns, which keeps the limits and "one lead per address" exact.
  const [settings] = await tx.select().from(leadSettings).for('update');
  if (!settings?.formEnabled) throw notFound('This form is closed. Please contact the gym directly.');
  const { token, ...sent } = body;
  const requestId = readFormToken(settings.formSecret, token, now);
  const hash = requestHash(sent);
  const phone = settings.phoneField === 'off' ? undefined : body.phone || undefined;
  const message = settings.messageField === 'off' ? undefined : body.message || undefined;
  if (settings.phoneField === 'required' && !phone) throw badRequest('Enter your phone number');
  if (settings.messageField === 'required' && !message) throw badRequest('Enter a message');
  if (body.website) return;

  const [repeat] = await tx
    .select({ requestHash: personActivities.requestHash })
    .from(personActivities)
    .where(and(eq(personActivities.kind, 'enquiry'), eq(personActivities.requestId, requestId)));
  if (repeat) return assertSameRequest(repeat, hash, sentBefore);
  await assertBelowLimits(tx);

  const enquiry = { ...body, phone, message };
  let person = await byEmail(tx, body.email);
  const added = person ? undefined : await addLead(tx, messenger, orgId, enquiry);
  person ??= added ?? (await byEmail(tx, body.email));

  const { firstName, lastName, email, marketingOptIn = false } = body;
  const [activity] = await tx
    .insert(personActivities)
    .values({
      orgId,
      personId: person!.id,
      kind: 'enquiry',
      body: message ?? null,
      data: { name: `${firstName} ${lastName}`, email, phone: phone ?? null, marketingOptIn, source: tidy(body.source) ?? null },
      requestId,
      requestHash: hash,
    })
    .returning();
  if (!added) {
    // Whoever wrote may not be this person, so nothing on the profile changes. Staff see what was typed and take it from there.
    const today = localDate(now, await orgTimezone(tx, orgId));
    await tx.update(people).set({ followUpOn: sql`least(${people.followUpOn}, ${today}::date)` }).where(eq(people.id, person!.id));
    if (person!.leadStage === 'lost') await setStage(tx, person!, 'new');
  }
  await emit(tx, orgId, 'lead.enquired', { personId: person!.id, activityId: activity!.id, known: !added });
}
