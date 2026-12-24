'use client';

import { useEffect, useRef, useState } from 'react';
import { api, type Person } from '@/lib/api';
import { fullName } from '@/lib/format';
import { useStaff } from '@/lib/session';
import { Field, Select, Textarea, type Tone } from '@/app/ui';

type Status = Person['status'];
export const statusTones: Record<Status, Tone> = { lead: 'info', active: 'good', inactive: 'neutral' };
export const statusLabels: Record<Status, string> = { lead: 'Lead', active: 'Active', inactive: 'Inactive' };

export function PersonFields({ person }: { person?: Person }) {
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="First name" name="firstName" required maxLength={80} defaultValue={person?.firstName} autoComplete="off" />
        <Field label="Last name" name="lastName" required maxLength={80} defaultValue={person?.lastName} autoComplete="off" />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          label="Email (optional)"
          name="email"
          type="email"
          maxLength={254}
          defaultValue={person?.email ?? ''}
          autoComplete="off"
          hint="Needed to invite them to sign up"
        />
        <Field label="Phone (optional)" name="phone" type="tel" maxLength={40} defaultValue={person?.phone ?? ''} autoComplete="off" />
      </div>
      <Select label="Status" name="status" defaultValue={person?.status ?? 'lead'}>
        <option value="lead">Lead: interested, not a member yet</option>
        <option value="active">Active member</option>
        <option value="inactive">Inactive</option>
      </Select>
      <Textarea label="Notes (optional)" name="notes" rows={3} maxLength={5000} defaultValue={person?.notes ?? ''} />
    </>
  );
}

/**
 * Names for a set of person ids. Invoices and signatures carry only the id, so
 * each profile is fetched once and remembered for the life of the page.
 */
export function usePersonNames(ids: Array<string | null>): Map<string, string> {
  const { orgId, can } = useStaff();
  const allowed = can('people.read');
  const [names, setNames] = useState<Map<string, string>>(new Map());
  const requested = useRef(new Set<string>());
  const key = [...new Set(ids.filter((id) => id !== null))].sort().join(',');

  useEffect(() => {
    if (!allowed) return;
    // Not cancelled on cleanup: an id is only asked for once, so its answer must always be kept.
    const missing = key.split(',').filter((id) => id && !requested.current.has(`${orgId}:${id}`));
    for (const id of missing) requested.current.add(`${orgId}:${id}`);
    void Promise.all(
      missing.map(async (personId) => {
        const { data } = await api.GET('/v1/orgs/{orgId}/people/{personId}', { params: { path: { orgId, personId } } }).catch(() => ({ data: undefined }));
        return data ? ([personId, fullName(data)] as const) : undefined;
      }),
    ).then((found) => {
      const entries = found.filter((x) => x !== undefined);
      if (entries.length > 0) setNames((current) => new Map([...current, ...entries]));
    });
  }, [orgId, allowed, key]);

  return names;
}
