'use client';

import { useState } from 'react';
import { errorCode, type Coach, type Location } from '@/lib/api';
import { Checkbox, Field, Select } from '@/app/ui';

/** Refusals that staff may set aside. */
const OVERRIDABLE = new Set(['coach_issues', 'waiver_required']);

/** Runs a request that staff may repeat with `override`, and shows the choice once the API has said why it would refuse. */
export function useOverride() {
  const [offered, setOffered] = useState(false);
  return {
    note: (error: unknown) => setOffered(OVERRIDABLE.has(errorCode(error) ?? '')),
    chosen: (form: FormData) => form.get('override') === 'on',
    field: (label: string) => offered && <Checkbox name="override" label={label} />,
  };
}

export function PlaceFields({
  coaches,
  locations,
  value,
  onChange,
}: {
  coaches: Coach[];
  locations: Location[];
  value: { coachUserId: string; locationId: string; date: string; time: string };
  onChange: (value: { coachUserId: string; locationId: string; date: string; time: string }) => void;
}) {
  const location = locations.find((l) => l.id === value.locationId)!;
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2">
        {coaches.length > 1 && (
          <Select label="Coach" value={value.coachUserId} onChange={(event) => onChange({ ...value, coachUserId: event.target.value })}>
            {coaches.map((c) => (
              <option key={c.userId} value={c.userId}>
                {c.name}
              </option>
            ))}
          </Select>
        )}
        {locations.length > 1 && (
          <Select label="Location" value={value.locationId} onChange={(event) => onChange({ ...value, locationId: event.target.value })}>
            {locations.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </Select>
        )}
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Date" type="date" required value={value.date} onChange={(event) => onChange({ ...value, date: event.target.value })} />
        <Field label="Time" type="time" required value={value.time} onChange={(event) => onChange({ ...value, time: event.target.value })} hint={`In ${location.timezone}`} />
      </div>
    </>
  );
}
