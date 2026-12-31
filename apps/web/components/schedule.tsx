'use client';

import { useEffect, useState } from 'react';
import type { Location } from '@/lib/api';
import { Select } from '@/app/ui';
import { programOptions, usePrograms } from './training-lists';

/** The program whose workout a class does. Left out until the programs are known, so that saving early cannot clear the choice. */
export function ProgramSelect({ defaultValue }: { defaultValue?: string | null }) {
  const programs = usePrograms();
  if (!programs.data) return null;
  return (
    <Select label="Workout program (optional)" name="programId" defaultValue={defaultValue ?? ''} hint="Members see its workout with each class.">
      <option value="">None</option>
      {programOptions(programs.data, defaultValue)}
    </Select>
  );
}

const LOCATION_KEY = 'openjim.frontDeskLocation';

/** The location this device stands at, remembered in the browser: the front desk and the till are the same counter. */
export function useDeskLocation(locations: Location[] | undefined): [Location | undefined, (id: string) => void] {
  const [chosen, setChosen] = useState<string>();
  useEffect(() => setChosen(window.localStorage.getItem(LOCATION_KEY) ?? undefined), []);
  const choose = (id: string) => {
    window.localStorage.setItem(LOCATION_KEY, id);
    setChosen(id);
  };
  return [locations?.find((l) => l.id === chosen) ?? locations?.[0], choose];
}

export function LocationSelect({
  locations,
  value,
  disabled = false,
  onChange,
}: {
  locations: Location[];
  value: string;
  disabled?: boolean;
  onChange: (id: string) => void;
}) {
  const zone = locations.find((l) => l.id === value)?.timezone;
  return (
    <Select label="Location" value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)} hint={zone ? `Times are in ${zone}` : undefined}>
      {locations.map((l) => (
        <option key={l.id} value={l.id}>
          {l.name}
        </option>
      ))}
    </Select>
  );
}
