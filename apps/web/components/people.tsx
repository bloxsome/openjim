'use client';

import type { Person } from '@/lib/api';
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
