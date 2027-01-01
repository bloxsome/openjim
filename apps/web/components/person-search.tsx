'use client';

import { useState } from 'react';
import { api, type Person } from '@/lib/api';
import { fullName } from '@/lib/format';
import { useDebounced, useLoad } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { Button, Field } from '@/app/ui';

export function PersonSearch({ label, onPick }: { label: string; onPick: (person: Person) => void }) {
  const { orgId } = useStaff();
  const [q, setQ] = useState('');
  const search = useDebounced(q.trim());
  const people = useLoad<Person[]>(
    search.length >= 2 ? () => api.GET('/v1/orgs/{orgId}/people', { params: { path: { orgId }, query: { q: search, limit: 8 } } }) : null,
    [orgId, search],
  );
  const found = search.length >= 2 ? people.data : undefined;
  return (
    <div className="max-w-md space-y-2">
      <Field label={label} type="search" value={q} maxLength={100} placeholder="Type a name or email" onChange={(event) => setQ(event.target.value)} />
      {found?.length === 0 && <p className="text-sm text-muted">Nobody matches “{search}”.</p>}
      {found && found.length > 0 && (
        <ul aria-label="Search results" className="divide-y divide-border rounded-md border border-border">
          {found.map((p) => (
            <li key={p.id} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
              <span className="min-w-0 truncate">{fullName(p)}</span>
              <Button
                small
                variant="secondary"
                onClick={() => {
                  onPick(p);
                  setQ('');
                }}
              >
                Add
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
