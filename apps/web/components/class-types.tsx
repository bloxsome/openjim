'use client';

import { useState } from 'react';
import { api, failure, type ClassType } from '@/lib/api';
import { text } from '@/lib/format';
import { useLoad, type Loaded } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { ActionButton, Badge, Button, Card, EmptyState, ErrorNote, Field, Form, Loading, Modal, Select } from '@/app/ui';

export function useClassTypes() {
  const { orgId } = useStaff();
  return useLoad<ClassType[]>(() => api.GET('/v1/orgs/{orgId}/class-types', { params: { path: { orgId } } }), [orgId]);
}

/** Left out while the gym has no types: they only matter to gyms whose plans cover some classes and not others. */
export function ClassTypeSelect({ current }: { current?: { id: string; name: string } | null }) {
  const types = useClassTypes();
  const choices = (types.data ?? []).filter((t) => t.active || t.id === current?.id);
  if (types.error) return <ErrorNote>{types.error}</ErrorNote>;
  if (choices.length === 0) return null;
  return (
    <Select
      // The options arrive after the first render, when a default value has already been applied.
      key={choices.length}
      label="Class type (optional)"
      name="classTypeId"
      defaultValue={current?.id ?? ''}
      hint="Plans can cover chosen class types only. A class without a type needs a plan that covers every class."
    >
      <option value="">No type</option>
      {choices.map((t) => (
        <option key={t.id} value={t.id}>
          {t.name}
        </option>
      ))}
    </Select>
  );
}

export function ClassTypesCard({ manage }: { manage: boolean }) {
  const { orgId } = useStaff();
  const types = useClassTypes();
  const [editing, setEditing] = useState<ClassType>();
  return (
    <Card>
      <p className="mb-4 text-sm text-muted">
        Class types let a plan cover some classes and not others, such as yoga but not strength. Choose the type on each class, then what each plan covers.
      </p>
      <ErrorNote>{types.error}</ErrorNote>
      {!types.data && !types.error && <Loading />}
      {types.data?.length === 0 && <EmptyState title="No class types yet">Every plan covers every class until you add types.</EmptyState>}
      {types.data && types.data.length > 0 && (
        <ul aria-label="Class types" className="divide-y divide-border">
          {types.data.map((type) => (
            <li key={type.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span>
                <span className="font-medium">{type.name}</span> {!type.active && <Badge>Not in use</Badge>}
              </span>
              {manage && (
                <span className="flex flex-wrap gap-2">
                  <Button small variant="secondary" onClick={() => setEditing(type)}>
                    Rename
                  </Button>
                  <ActionButton
                    onAction={async () => {
                      const result = await api.PATCH('/v1/orgs/{orgId}/class-types/{classTypeId}', {
                        params: { path: { orgId, classTypeId: type.id } },
                        body: { active: !type.active },
                      });
                      const message = failure(result, 'Could not update the class type');
                      if (message) return message;
                      types.reload();
                    }}
                  >
                    {type.active ? 'Stop using' : 'Use again'}
                  </ActionButton>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {manage && <AddClassType types={types} />}
      {editing && (
        <Modal title={`Rename ${editing.name}`} onClose={() => setEditing(undefined)}>
          <Form
            submit="Save name"
            onCancel={() => setEditing(undefined)}
            onSubmit={async (form) => {
              const result = await api.PATCH('/v1/orgs/{orgId}/class-types/{classTypeId}', {
                params: { path: { orgId, classTypeId: editing.id } },
                body: { name: text(form, 'name') ?? '' },
              });
              const message = failure(result, 'Could not rename the class type');
              if (message) return message;
              setEditing(undefined);
              types.reload();
            }}
          >
            <Field label="Name" name="name" required maxLength={60} defaultValue={editing.name} />
          </Form>
        </Modal>
      )}
    </Card>
  );
}

function AddClassType({ types }: { types: Loaded<ClassType[]> }) {
  const { orgId } = useStaff();
  return (
    <Form
      submit="Add class type"
      busy="Adding…"
      resetOnSuccess
      inline
      className="mt-4 grid gap-3 border-t border-border pt-4 sm:grid-cols-[1fr_auto] sm:items-end"
      onSubmit={async (form) => {
        const result = await api.POST('/v1/orgs/{orgId}/class-types', { params: { path: { orgId } }, body: { name: text(form, 'name') ?? '' } });
        const message = failure(result, 'Could not add the class type');
        if (message) return message;
        types.reload();
      }}
    >
      <Field label="New class type" name="name" required maxLength={60} placeholder="e.g. Yoga" />
    </Form>
  );
}
