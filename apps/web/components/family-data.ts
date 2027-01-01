'use client';

import { api, type Family, type FamilyPerson, type PaymentMethod } from '@/lib/api';
import { fullName } from '@/lib/format';
import { useLoad, type Loaded } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { methodLabel, useTestLabels } from './payment-method-label';

/** The family of a person, null when they are in none. */
export function useFamily(personId: string | undefined): Loaded<Family | null> {
  const { orgId } = useStaff();
  return useLoad<Family | null>(personId ? () => api.GET('/v1/orgs/{orgId}/people/{personId}/family', { params: { path: { orgId, personId } } }) : null, [orgId, personId]);
}

/** A stored method someone can be charged to. */
export type MethodChoice = { id: string; label: string };

/** What staff can charge someone to: their own stored methods, then those of whoever pays for their family. Pass no person to read nothing. */
export function useMethodChoices(personId: string | undefined, family: Family | null | undefined, labelTick = 0) {
  const { orgId } = useStaff();
  // Labels are read again after a method is saved so the new one shows its test name.
  const labels = useTestLabels(labelTick);
  const payer = personId ? family?.people.find((p) => p.personId === family.payerId && p.personId !== personId) : undefined;
  const payerId = payer?.personId;
  const methodsOf = (id: string | undefined) => (id ? () => api.GET('/v1/orgs/{orgId}/people/{personId}/payment-methods', { params: { path: { orgId, personId: id } } }) : null);
  const own = useLoad<PaymentMethod[]>(methodsOf(personId), [orgId, personId, labelTick]);
  const theirs = useLoad<PaymentMethod[]>(methodsOf(payerId), [orgId, payerId]);
  const choices: MethodChoice[] = [
    ...(personId ? (own.data ?? []) : []).map((m) => ({ id: m.id, label: methodLabel(m, labels) })),
    ...(payer ? (theirs.data ?? []) : []).map((m) => ({ id: m.id, label: `${methodLabel(m, labels)}, of ${fullName(payer!)}` })),
  ];
  return { own, payer, labels, choices, error: own.error ?? theirs.error };
}

export const guardiansFor = (family: Family | null | undefined, personId: string): FamilyPerson[] =>
  family?.people.some((p) => p.personId === personId && p.role === 'child') ? family.people.filter((p) => p.role === 'guardian') : [];
