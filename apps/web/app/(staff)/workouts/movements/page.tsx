'use client';

import { useState } from 'react';
import { useMovements } from '@/components/training-lists';
import { api, failure, type Movement } from '@/lib/api';
import { text } from '@/lib/format';
import { useStaff } from '@/lib/session';
import { Badge, Button, Card, Checkbox, EmptyState, Field, Form, LoadError, Loading, Modal, PageHeader, Select, Table, Td, Textarea, Th } from '../../../ui';
import { isKeyOf } from '../../choice';

const CATEGORIES: Record<Movement['category'], string> = {
  barbell: 'Barbell',
  dumbbell_kettlebell: 'Dumbbell and kettlebell',
  gymnastics: 'Gymnastics',
  cardio: 'Cardio',
  accessory: 'Accessory',
};
const MEASURES: Record<Movement['measure'], string> = { load: 'Weight', reps: 'Reps', distance: 'Distance', time: 'Time', calories: 'Calories' };

export default function MovementsPage() {
  const { can } = useStaff();
  const manage = can('workout.manage');
  const movements = useMovements();
  const [q, setQ] = useState('');
  const [category, setCategory] = useState('');
  const [editing, setEditing] = useState<Movement | 'new'>();
  const found = (movements.data ?? []).filter((m) => m.name.toLowerCase().includes(q.trim().toLowerCase()) && (!category || m.category === category));
  return (
    <>
      <PageHeader
        title="Movements"
        subtitle="What parts of a workout can be linked to, so that members build up records"
        actions={manage && <Button onClick={() => setEditing('new')}>Add a movement</Button>}
      />
      <Card>
        <div className="mb-4 grid gap-4 sm:grid-cols-2">
          <Field label="Search" type="search" value={q} onChange={(event) => setQ(event.target.value)} />
          <Select label="Category" value={category} onChange={(event) => setCategory(event.target.value)}>
            <option value="">All categories</option>
            {Object.entries(CATEGORIES).map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </Select>
        </div>
        <LoadError error={movements.error} onRetry={movements.reload} />
        {!movements.data && !movements.error && <Loading />}
        {movements.data && found.length === 0 && <EmptyState title="No movement matches">Try another word, or add it.</EmptyState>}
        {found.length > 0 && (
          <Table
            caption="Movements"
            head={
              <>
                <Th>Name</Th>
                <Th>Category</Th>
                <Th>Measured by</Th>
                <Th>
                  <span className="sr-only">Actions</span>
                </Th>
              </>
            }
          >
            {found.map((m) => (
              <tr key={m.id}>
                <Td>
                  <span className="font-medium">{m.name}</span> {!m.active && <Badge>Not in use</Badge>}
                  {m.description && <span className="block max-w-md text-xs break-words text-muted">{m.description}</span>}
                </Td>
                <Td>{CATEGORIES[m.category]}</Td>
                <Td>{MEASURES[m.measure]}</Td>
                <Td>
                  {manage && (
                    <Button small variant="secondary" aria-label={`Edit ${m.name}`} onClick={() => setEditing(m)}>
                      Edit
                    </Button>
                  )}
                </Td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      {editing && (
        <Modal title={editing === 'new' ? 'Add a movement' : `Edit ${editing.name}`} onClose={() => setEditing(undefined)}>
          <MovementForm
            movement={editing === 'new' ? undefined : editing}
            onCancel={() => setEditing(undefined)}
            onDone={() => {
              setEditing(undefined);
              movements.reload();
            }}
          />
        </Modal>
      )}
    </>
  );
}

function MovementForm({ movement, onCancel, onDone }: { movement: Movement | undefined; onCancel: () => void; onDone: () => void }) {
  const { orgId } = useStaff();
  return (
    <Form
      submit={movement ? 'Save changes' : 'Add movement'}
      onCancel={onCancel}
      onSubmit={async (form) => {
        const description = text(form, 'description');
        const [category, measure] = [form.get('category'), form.get('measure')];
        if (!isKeyOf(CATEGORIES, category) || !isKeyOf(MEASURES, measure)) return 'Choose a category and what the movement is measured by.';
        const fields = { name: text(form, 'name') ?? '', category, measure };
        const result = movement
          ? await api.PATCH('/v1/orgs/{orgId}/movements/{movementId}', {
              params: { path: { orgId, movementId: movement.id } },
              body: { ...fields, description: description ?? null, active: form.get('active') === 'on' },
            })
          : await api.POST('/v1/orgs/{orgId}/movements', { params: { path: { orgId } }, body: { ...fields, ...(description ? { description } : {}) } });
        const message = failure(result, 'Could not save the movement');
        if (message) return message;
        onDone();
      }}
    >
      <Field label="Name" name="name" required maxLength={80} defaultValue={movement?.name} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Select label="Category" name="category" defaultValue={movement?.category ?? 'accessory'}>
          {Object.entries(CATEGORIES).map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </Select>
        <Select label="Measured by" name="measure" defaultValue={movement?.measure ?? 'load'} hint="Weight gives rep maxes and percentages.">
          {Object.entries(MEASURES).map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </Select>
      </div>
      <Textarea label="Description (optional)" name="description" rows={3} maxLength={2000} defaultValue={movement?.description ?? ''} />
      {movement && <Checkbox name="active" label="In use" hint="Untick to stop offering it. Records keep it." defaultChecked={movement.active} />}
    </Form>
  );
}
