import type { api } from '@openjim/contracts';
import { and, asc, eq, inArray } from 'drizzle-orm';
import type { z } from 'zod';
import type { Tx } from '../../db/client.js';
import { appointmentTypes, coachProfiles, coachWeeklyHours, locations, orgs, taxRates } from '../../db/schema.js';
import { emit } from '../../events/outbox.js';
import { badRequest, notFound } from '../../lib/errors.js';
import { formatAmount } from '../../lib/format.js';
import type { TaxRateRow } from '../billing/invoices.js';
import { totalOf } from '../billing/tax.js';
import { assertLocation } from '../schedule.service.js';

export type TypeRow = typeof appointmentTypes.$inferSelect;

export const toType = (t: TypeRow, tax: TaxRateRow | null) => {
  const { orgId: _orgId, createdAt: _createdAt, ...fields } = t;
  return { ...fields, totalAmount: t.priceAmount === null ? null : totalOf(t.priceAmount, tax) };
};

export async function listTypes(tx: Tx): Promise<Array<ReturnType<typeof toType>>> {
  const rows = await tx.select({ type: appointmentTypes, tax: taxRates }).from(appointmentTypes).leftJoin(taxRates, eq(taxRates.id, appointmentTypes.taxRateId)).orderBy(asc(appointmentTypes.name));
  return rows.map(({ type, tax }) => toType(type, tax));
}

export async function getType(tx: Tx, typeId: string): Promise<TypeRow> {
  const [type] = await tx.select().from(appointmentTypes).where(eq(appointmentTypes.id, typeId));
  if (!type) throw notFound('Appointment type not found');
  return type;
}

/** The parts of a type that point at something else must point at something in use. */
async function assertReferences(tx: Tx, body: z.infer<typeof api.UpdateAppointmentTypeBody>): Promise<void> {
  if (body.taxRateId) {
    // The lock keeps the rate from being retired while it is being put on a type.
    const [rate] = await tx.select({ active: taxRates.active }).from(taxRates).where(eq(taxRates.id, body.taxRateId)).for('share');
    if (!rate?.active) throw badRequest('Unknown or inactive tax rate');
  }
  if (body.coachUserIds) {
    const known = await tx.select({ userId: coachProfiles.userId }).from(coachProfiles).where(inArray(coachProfiles.userId, body.coachUserIds));
    if (known.length !== new Set(body.coachUserIds).size) throw badRequest('Unknown coach');
  }
  for (const locationId of body.locationIds ?? []) await assertLocation(tx, locationId);
}

export async function createType(tx: Tx, orgId: string, body: z.infer<typeof api.CreateAppointmentTypeBody>): Promise<TypeRow> {
  await assertReferences(tx, body);
  const [org] = await tx.select({ currency: orgs.defaultCurrency }).from(orgs);
  const [type] = await tx.insert(appointmentTypes).values({ orgId, currency: org!.currency, ...body }).returning();
  await emit(tx, orgId, 'appointment_type.created', { typeId: type!.id, name: type!.name });
  return type!;
}

export async function updateType(tx: Tx, orgId: string, typeId: string, body: z.infer<typeof api.UpdateAppointmentTypeBody>): Promise<TypeRow> {
  await assertReferences(tx, body);
  const current = await getType(tx, typeId);
  if (!Object.keys(body).length) return current;
  const [type] = await tx.update(appointmentTypes).set(body).where(eq(appointmentTypes.id, typeId)).returning();
  await emit(tx, orgId, 'appointment_type.updated', { typeId, name: type!.name, active: type!.active });
  return type!;
}

// For those who book ------------------------------------------------------------

/** "24 hours", "2 days", "90 minutes". */
export function duration(minutes: number): string {
  const [n, unit] = minutes % 1440 === 0 && minutes > 1440 ? [minutes / 1440, 'day'] : minutes % 60 === 0 ? [minutes / 60, 'hour'] : [minutes, 'minute'];
  return `${n} ${unit}${n === 1 ? '' : 's'}`;
}

/** What someone loses under one of the two rules, as the end of a sentence; undefined when nothing. */
function penalty(forfeits: boolean, feeAmount: number, currency: string): string | undefined {
  const parts = [...(forfeits ? ['the credit or payment is not returned'] : []), ...(feeAmount ? [`there is a fee of ${formatAmount(feeAmount, currency)}`] : [])];
  return parts.length ? parts.join(' and ') : undefined;
}

export function termsOf(t: TypeRow, withoutAccount: boolean): string {
  const free = t.priceAmount === 0;
  const late = penalty(t.lateCancelForfeits && !free, t.lateCancelFeeAmount, t.currency);
  const noShow = penalty(t.noShowForfeits && !free, t.noShowFeeAmount, t.currency);
  if (withoutAccount || (!late && !noShow)) return 'You can cancel at no cost until it starts.';
  const until = t.cancelCutoffMinutes ? `up to ${duration(t.cancelCutoffMinutes)} before` : 'until it starts';
  const sentences = [`You can move or cancel it at no cost ${late ? until : 'until it starts'}.`];
  if (late && t.cancelCutoffMinutes) sentences.push(late === noShow ? `After that, or if you do not come, ${late}.` : `After that, ${late}.`);
  if (noShow && (noShow !== late || !t.cancelCutoffMinutes)) sentences.push(`If you do not come, ${noShow}.`);
  return sentences.join(' ');
}

/** Active types with who offers them and where, leaving out those nobody can be booked for. */
export async function bookableTypes(tx: Tx, opts: { publicOnly: boolean }) {
  const types = await tx
    .select({ type: appointmentTypes, tax: taxRates })
    .from(appointmentTypes)
    .leftJoin(taxRates, eq(taxRates.id, appointmentTypes.taxRateId))
    .where(and(eq(appointmentTypes.active, true), opts.publicOnly ? eq(appointmentTypes.public, true) : undefined))
    .orderBy(asc(appointmentTypes.name));
  const places = await tx.select({ id: locations.id, name: locations.name, timezone: locations.timezone }).from(locations).orderBy(asc(locations.createdAt));
  const coaches = await tx
    .selectDistinct({ userId: coachProfiles.userId, name: coachProfiles.name, photoUrl: coachProfiles.photoUrl, locationId: coachWeeklyHours.locationId })
    .from(coachProfiles)
    .innerJoin(coachWeeklyHours, eq(coachWeeklyHours.userId, coachProfiles.userId))
    .where(eq(coachProfiles.active, true))
    .orderBy(asc(coachProfiles.name));
  const found = [];
  for (const { type: t, tax } of types) {
    const offered = places.filter((l) => !t.locationIds || t.locationIds.includes(l.id));
    const who = coaches.filter((c) => (!t.coachUserIds || t.coachUserIds.includes(c.userId)) && offered.some((l) => l.id === c.locationId));
    if (!who.length) continue;
    found.push({
      row: t,
      view: {
        id: t.id,
        name: t.name,
        description: t.description,
        durationMinutes: t.durationMinutes,
        capacity: t.capacity,
        totalAmount: t.priceAmount === null ? null : totalOf(t.priceAmount, tax),
        currency: t.currency,
        bookingHorizonDays: t.bookingHorizonDays,
        coaches: [...new Map(who.map(({ locationId: _locationId, ...c }) => [c.userId, c])).values()],
        locations: offered.filter((l) => who.some((c) => c.locationId === l.id)),
        terms: termsOf(t, opts.publicOnly),
      },
    });
  }
  return found;
}
