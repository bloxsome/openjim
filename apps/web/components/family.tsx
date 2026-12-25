'use client';

import Link from 'next/link';
import { useState } from 'react';
import { PersonSearch } from '@/components/workouts';
import { api, failure, type ApiResult, type Body, type Family, type FamilyPerson, type PaymentMethod, type Person } from '@/lib/api';
import { fullName, text } from '@/lib/format';
import { useLoad, type Loaded } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { ActionButton, Badge, Button, Card, ErrorNote, Field, Form, Loading, Modal, Select, type Tone } from '@/app/ui';
import { methodLabel, useTestLabels } from './billing';
import { oneOf } from './choice';

type Role = FamilyPerson['role'];
const ROLE_KEYS = ['guardian', 'adult', 'child'] as const satisfies readonly Role[];
type NewMember = Body<'/v1/orgs/{orgId}/families/{familyId}/members', 'post'>;

const ROLES: Record<Role, { label: string; tone: Tone; hint: string }> = {
  guardian: { label: 'Guardian', tone: 'info', hint: 'Signs, books and checks in for the children of the family.' },
  adult: { label: 'Adult', tone: 'neutral', hint: 'Looks after themselves. Sees nothing of the others.' },
  child: { label: 'Child', tone: 'neutral', hint: 'Has no account. The guardians act for them and get their messages.' },
};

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

function RoleSelect({ label, name = 'role', defaultRole, noChild }: { label: string; name?: string; defaultRole: Role; noChild?: boolean }) {
  const [role, setRole] = useState(defaultRole);
  return (
    <Select label={label} name={name} value={role} onChange={(event) => setRole(oneOf(ROLE_KEYS, event.target.value) ?? role)} hint={ROLES[role].hint}>
      {ROLE_KEYS.filter((r) => !(noChild && r === 'child')).map((r) => (
          <option key={r} value={r}>
            {ROLES[r].label}
          </option>
        ))}
    </Select>
  );
}

export function FamilyCard({ person, family: loaded, onChanged }: { person: Person; family: Loaded<Family | null>; onChanged: () => void }) {
  const { orgId, can } = useStaff();
  const manage = can('people.manage');
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<FamilyPerson>();
  const family = loaded.data;
  const changed = () => {
    setAdding(false);
    setEditing(undefined);
    loaded.reload();
    onChanged();
  };
  const at = (familyId: string, personId: string) => ({ params: { path: { orgId, familyId, personId } } });

  return (
    <Card
      title="Family"
      actions={
        manage &&
        family !== undefined && (
          <Button small variant="secondary" onClick={() => setAdding(true)}>
            {family ? 'Add someone' : 'Start a family'}
          </Button>
        )
      }
    >
      <ErrorNote>{loaded.error}</ErrorNote>
      {family === undefined && !loaded.error && <Loading />}
      {family === null && (
        <p className="text-sm text-muted">{person.firstName} is not linked to anyone. In a family, a guardian acts for children and one person can pay for everybody.</p>
      )}
      {family && (
        <div className="space-y-4">
          <ul aria-label="People in this family" className="divide-y divide-border">
            {family.people.map((p) => (
              <li key={p.personId} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                <span className="inline-flex flex-wrap items-center gap-2">
                  {p.personId === person.id ? (
                    <span className="font-medium">{fullName(p)}</span>
                  ) : (
                    <Link href={`/people/${p.personId}`} className="font-medium text-brand-ink underline">
                      {fullName(p)}
                    </Link>
                  )}
                  <Badge tone={ROLES[p.role].tone}>{ROLES[p.role].label}</Badge>
                  {p.personId === family.payerId && <Badge tone="good">Pays for the family</Badge>}
                </span>
                {manage && (
                  <span className="flex flex-wrap gap-2">
                    <Button small variant="secondary" aria-label={`Change role of ${fullName(p)}`} onClick={() => setEditing(p)}>
                      Change role
                    </Button>
                    <ActionButton
                      variant="danger"
                      confirm={{
                        title: `Take ${p.firstName} out of the family?`,
                        body:
                          p.role === 'child'
                            ? `The guardians can no longer act for ${p.firstName}, and what they signed for ${p.firstName} stops counting.`
                            : `${p.firstName} can no longer act or pay for the others. Their own profile stays as it is.`,
                        action: 'Take out',
                      }}
                      onAction={async () => {
                        const message = failure(await api.DELETE('/v1/orgs/{orgId}/families/{familyId}/members/{personId}', at(family.id, p.personId)), 'Could not take them out');
                        if (message) return message;
                        changed();
                      }}
                    >
                      Take out
                    </ActionButton>
                  </span>
                )}
              </li>
            ))}
          </ul>
          {manage && can('billing.manage') && <PayerForm key={family.payerId} family={family} onSaved={changed} />}
          <p className="text-xs text-muted">
            The saved payment methods of whoever pays can be used for everyone here. Memberships charged to them move to the usual method of a new payer.
          </p>
        </div>
      )}
      {editing && family && (
        <Modal title={`Role of ${fullName(editing)}`} onClose={() => setEditing(undefined)}>
          <Form
            submit="Save role"
            onCancel={() => setEditing(undefined)}
            onSubmit={async (form) => {
              const result = await api.PATCH('/v1/orgs/{orgId}/families/{familyId}/members/{personId}', { ...at(family.id, editing.personId), body: { role: oneOf(ROLE_KEYS, form.get('role')) ?? editing.role } });
              const message = failure(result, 'Could not change the role');
              if (message) return message;
              changed();
            }}
          >
            <RoleSelect label="Role" defaultRole={editing.role} noChild={editing.hasAccount} />
            {editing.role === 'child' && (
              <p className="text-sm text-muted">
                Once {editing.firstName} is an adult, the guardians can no longer act for them and {editing.firstName} signs waivers again. You can then invite them to an account of
                their own.
              </p>
            )}
          </Form>
        </Modal>
      )}
      {adding && (
        <Modal title={family ? 'Add someone to the family' : `Start a family with ${person.firstName}`} onClose={() => setAdding(false)}>
          <AddForm
            person={person}
            starting={!family}
            onCancel={() => setAdding(false)}
            onDone={changed}
            save={(member, ownRole) =>
              family
                ? api.POST('/v1/orgs/{orgId}/families/{familyId}/members', { params: { path: { orgId, familyId: family.id } }, body: member })
                : api.POST('/v1/orgs/{orgId}/families', { params: { path: { orgId } }, body: { personId: person.id, role: ownRole, with: member } })
            }
          />
        </Modal>
      )}
    </Card>
  );
}

/** Who pays for everybody: one of the adults, or nobody. */
function PayerForm({ family, onSaved }: { family: Family; onSaved: () => void }) {
  const { orgId } = useStaff();
  return (
    <Form
      submit="Save"
      inline
      className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end"
      onSubmit={async (form) => {
        const result = await api.PUT('/v1/orgs/{orgId}/families/{familyId}/payer', {
          params: { path: { orgId, familyId: family.id } },
          body: { payerId: text(form, 'payerId') ?? null },
        });
        const message = failure(result, 'Could not change who pays');
        if (message) return message;
        onSaved();
      }}
    >
      <Select label="Who pays for the family" name="payerId" defaultValue={family.payerId ?? ''}>
        <option value="">Everyone pays for themselves</option>
        {family.people
          .filter((p) => p.role !== 'child')
          .map((p) => (
            <option key={p.personId} value={p.personId}>
              {fullName(p)}
            </option>
          ))}
      </Select>
    </Form>
  );
}

function AddForm({
  person,
  starting,
  save,
  onDone,
  onCancel,
}: {
  person: Person;
  starting: boolean;
  save: (member: NewMember, ownRole: Role) => Promise<ApiResult>;
  onDone: () => void;
  onCancel: () => void;
}) {
  const [known, setKnown] = useState(false);
  const [picked, setPicked] = useState<Person>();
  return (
    <Form
      submit={starting ? 'Start family' : 'Add'}
      onCancel={onCancel}
      onSubmit={async (form) => {
        const role = oneOf(ROLE_KEYS, form.get('role')) ?? 'adult';
        if (known && !picked) return 'Search for the person and choose them.';
        const member: NewMember = known
          ? { personId: picked!.id, role }
          : { newPerson: { firstName: text(form, 'firstName') ?? '', lastName: text(form, 'lastName') ?? '' }, role };
        const message = failure(await save(member, oneOf(ROLE_KEYS, form.get('ownRole')) ?? 'guardian'), 'Could not save the family');
        if (message) return message;
        onDone();
      }}
    >
      {starting && <RoleSelect label={`${person.firstName} is`} name="ownRole" defaultRole="guardian" noChild={person.hasAccount} />}
      <Select label="Who to add" value={known ? 'known' : 'new'} onChange={(event) => setKnown(event.target.value === 'known')}>
        <option value="new">Someone new, by name only</option>
        <option value="known">Someone with a profile here</option>
      </Select>
      {known ? (
        picked ? (
          <p className="flex items-center gap-2 text-sm">
            <span className="font-medium">{fullName(picked)}</span>
            <Button small variant="secondary" onClick={() => setPicked(undefined)}>
              Choose someone else
            </Button>
          </p>
        ) : (
          <PersonSearch label="Find a person" onPick={setPicked} />
        )
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="First name" name="firstName" required maxLength={80} autoComplete="off" />
          <Field label="Last name" name="lastName" required maxLength={80} autoComplete="off" defaultValue={person.lastName} />
        </div>
      )}
      <RoleSelect key={picked?.id} label="Their role" defaultRole={picked?.hasAccount ? 'adult' : 'child'} noChild={!!picked?.hasAccount} />
    </Form>
  );
}
