'use client';

import { useState } from 'react';
import { publishRule, usePrograms } from '@/components/training-lists';
import { api, failure, type Location, type Program } from '@/lib/api';
import { text, wholeNumber } from '@/lib/format';
import { useLoad } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { Badge, Button, Card, Checkbox, Field, Form, LoadError, Loading, Modal, PageHeader, Select, Table, Td, Textarea, Th } from '../../../ui';

export default function ProgramsPage() {
  const { orgId, can } = useStaff();
  const manage = can('workout.manage');
  const programs = usePrograms();
  const locations = useLoad<Location[]>(() => api.GET('/v1/orgs/{orgId}/locations', { params: { path: { orgId } } }), [orgId]);
  const [editing, setEditing] = useState<Program | 'new'>();
  return (
    <>
      <PageHeader
        title="Programs"
        subtitle="Each program has its own workout for a day. Link recurring classes to one on the Schedule page."
        actions={manage && <Button onClick={() => setEditing('new')}>Add a program</Button>}
      />
      <Card>
        <LoadError error={programs.error ?? locations.error} onRetry={() => (programs.reload(), locations.reload())} />
        {!programs.data && !programs.error && <Loading />}
        {programs.data && (
          <Table
            caption="Programs"
            head={
              <>
                <Th>Name</Th>
                <Th>Workouts publish</Th>
                <Th>Location</Th>
                <Th>
                  <span className="sr-only">Actions</span>
                </Th>
              </>
            }
          >
            {programs.data.map((p) => (
              <tr key={p.id}>
                <Td>
                  <span className="font-medium">{p.name}</span> {!p.active && <Badge>Not in use</Badge>}
                  {p.description && <span className="block max-w-md text-xs break-words text-muted">{p.description}</span>}
                </Td>
                <Td>
                  {publishRule(p)}
                  <span className="block text-xs text-muted">{p.timezone}</span>
                </Td>
                <Td>{p.locationId ? (locations.data?.find((l) => l.id === p.locationId)?.name ?? '…') : 'All locations'}</Td>
                <Td>
                  {manage && (
                    <Button small variant="secondary" aria-label={`Edit ${p.name}`} onClick={() => setEditing(p)}>
                      Edit
                    </Button>
                  )}
                </Td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      {editing && locations.data && (
        <Modal title={editing === 'new' ? 'Add a program' : `Edit ${editing.name}`} onClose={() => setEditing(undefined)}>
          <ProgramForm
            program={editing === 'new' ? undefined : editing}
            locations={locations.data}
            onCancel={() => setEditing(undefined)}
            onDone={() => {
              setEditing(undefined);
              programs.reload();
            }}
          />
        </Modal>
      )}
    </>
  );
}

function ProgramForm({ program, locations, onCancel, onDone }: { program: Program | undefined; locations: Location[]; onCancel: () => void; onDone: () => void }) {
  const { orgId } = useStaff();
  return (
    <Form
      submit={program ? 'Save changes' : 'Add program'}
      onCancel={onCancel}
      onSubmit={async (form) => {
        const publishDaysBefore = wholeNumber(form, 'publishDaysBefore');
        if (publishDaysBefore === null || Number.isNaN(publishDaysBefore) || publishDaysBefore > 14) return 'Days before must be a whole number from 0 to 14.';
        const fields = {
          name: text(form, 'name') ?? '',
          description: text(form, 'description') ?? null,
          locationId: text(form, 'locationId') ?? null,
          publishDaysBefore,
          publishTime: text(form, 'publishTime')!.slice(0, 5),
        };
        const result = program
          ? await api.PATCH('/v1/orgs/{orgId}/programs/{programId}', {
              params: { path: { orgId, programId: program.id } },
              body: { ...fields, active: form.get('active') === 'on' },
            })
          : await api.POST('/v1/orgs/{orgId}/programs', { params: { path: { orgId } }, body: fields });
        const message = failure(result, 'Could not save the program');
        if (message) return message;
        onDone();
      }}
    >
      <Field label="Name" name="name" required maxLength={80} defaultValue={program?.name} />
      <Textarea label="Description (optional)" name="description" rows={2} maxLength={2000} defaultValue={program?.description ?? ''} />
      <Select label="Location" name="locationId" defaultValue={program?.locationId ?? ''} hint="Publish times follow this location’s clock, or your first location’s.">
        <option value="">All locations</option>
        {locations.map((l) => (
          <option key={l.id} value={l.id}>
            {l.name}
          </option>
        ))}
      </Select>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          label="Publish, days before"
          name="publishDaysBefore"
          type="number"
          min={0}
          max={14}
          required
          defaultValue={program?.publishDaysBefore ?? 1}
          hint="0 is the day itself."
        />
        <Field label="At" name="publishTime" type="time" required defaultValue={program?.publishTime ?? '20:00'} />
      </div>
      <p className="text-xs text-muted">A new time applies to workouts you publish from now on.</p>
      {program && <Checkbox name="active" label="In use" hint="Untick to stop planning for it. Past workouts and results stay." defaultChecked={program.active} />}
    </Form>
  );
}
