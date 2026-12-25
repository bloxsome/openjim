'use client';

import { useState } from 'react';
import { api, errorMessage, type ClassType, type Coach } from '@/lib/api';
import { text } from '@/lib/format';
import { useStaff } from '@/lib/session';
import { Button, Card, Checkbox, Field, Form, Notice, Select, Textarea } from '@/app/ui';
import { useClassTypes } from './class-types';

export function CoachPhoto({ coach, size = 'h-16 w-16' }: { coach: { name: string; photoUrl: string | null }; size?: string }) {
  if (coach.photoUrl) {
    // Photos are at any address a gym enters, so they cannot go through Next's image service.
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={coach.photoUrl} alt="" referrerPolicy="no-referrer" className={`${size} shrink-0 rounded-full object-cover`} />;
  }
  return (
    <span aria-hidden className={`${size} inline-flex shrink-0 items-center justify-center rounded-full bg-brand-soft font-semibold text-brand-ink`}>
      {coach.name.trim().charAt(0).toUpperCase()}
    </span>
  );
}

const publicPart = (form: FormData) => ({ name: text(form, 'name') ?? '', photoUrl: text(form, 'photoUrl') ?? null, bio: text(form, 'bio') ?? null });

function PublicFields({ coach }: { coach: Coach }) {
  return (
    <>
      <Field label="Name members see" name="name" required maxLength={120} defaultValue={coach.name} />
      <Field label="Photo address (optional)" name="photoUrl" type="url" pattern="https://.*" maxLength={500} defaultValue={coach.photoUrl ?? ''} hint="The https:// address of a picture" />
      <Textarea label="About (optional)" name="bio" rows={4} maxLength={2000} defaultValue={coach.bio ?? ''} />
    </>
  );
}

/** What a coach may change about themselves. */
export function MyProfileCard({ coach, onSaved }: { coach: Coach; onSaved: (coach: Coach) => void }) {
  const { orgId } = useStaff();
  const [saved, setSaved] = useState(false);
  return (
    <Card title="What members see of you">
      <Form
        submit="Save profile"
        onSubmit={async (form) => {
          setSaved(false);
          const result = await api.PATCH('/v1/orgs/{orgId}/coaching/profile', { params: { path: { orgId } }, body: publicPart(form) });
          if (!result.data) return errorMessage(result.error, 'Could not save your profile');
          onSaved(result.data);
          setSaved(true);
        }}
      >
        <PublicFields coach={coach} />
        {saved && <Notice tone="success">Profile saved.</Notice>}
      </Form>
    </Card>
  );
}

export function CoachProfileCard({ coach, onSaved }: { coach: Coach; onSaved: (coach: Coach) => void }) {
  const { orgId } = useStaff();
  const types = useClassTypes();
  const [every, setEvery] = useState(coach.classTypes === null);
  const [saved, setSaved] = useState(false);
  const choices = (types.data ?? []).filter((t) => t.active || coach.classTypes?.some((c) => c.id === t.id));
  return (
    <Card title="Profile">
      <Form
        submit="Save profile"
        onSubmit={async (form) => {
          setSaved(false);
          const result = await api.PUT('/v1/orgs/{orgId}/coaches/{userId}', {
            params: { path: { orgId, userId: coach.userId } },
            body: { ...publicPart(form), active: form.get('active') === 'on', classTypeIds: every ? null : form.getAll('classTypeIds').map(String) },
          });
          if (!result.data) return errorMessage(result.error, 'Could not save the profile');
          onSaved(result.data);
          setSaved(true);
        }}
      >
        <PublicFields coach={coach} />
        <Checkbox checked={every} onChange={(event) => setEvery(event.target.checked)} label="Can lead every class" />
        {!every && (
          <fieldset>
            <legend className="text-sm font-medium">Can lead</legend>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              {choices.map((t) => (
                <Checkbox key={t.id} name="classTypeIds" value={t.id} defaultChecked={coach.classTypes?.some((c) => c.id === t.id) ?? false} label={t.name} />
              ))}
            </div>
            <p className="mt-2 text-xs text-muted">{choices.length ? 'Classes without a type can be led by everyone.' : 'There are no class types yet. Add them on the Schedule page.'}</p>
          </fieldset>
        )}
        <Checkbox name="active" defaultChecked={coach.active} label="Coaching" hint="Untick when they stop. They keep their history, and are no longer offered for classes or shown to members." />
        {saved && <Notice tone="success">Profile saved.</Notice>}
      </Form>
    </Card>
  );
}

type Draft = { key: number; name: string; classTypeId: string; expiresOn: string };

export function QualificationsCard({ coach, onSaved }: { coach: Coach; onSaved: (coach: Coach) => void }) {
  const { orgId } = useStaff();
  const types = useClassTypes();
  const [rows, setRows] = useState<Draft[]>(() => coach.qualifications.map((q, key) => ({ key, name: q.name, classTypeId: q.classType?.id ?? '', expiresOn: q.expiresOn ?? '' })));
  const [saved, setSaved] = useState(false);
  const change = (key: number, set: Partial<Draft>) => {
    setSaved(false);
    setRows(rows.map((r) => (r.key === key ? { ...r, ...set } : r)));
  };
  const choices = (row: Draft): Array<Pick<ClassType, 'id' | 'name'>> => {
    const active = (types.data ?? []).filter((t) => t.active || t.id === row.classTypeId);
    const own = coach.qualifications.find((q) => q.classType?.id === row.classTypeId)?.classType;
    return own && !active.some((t) => t.id === own.id) ? [...active, own] : active;
  };
  return (
    <Card title="Qualifications">
      <p className="mb-4 text-sm text-muted">Once one has lapsed, assigning this coach to a class that needs it comes with a warning.</p>
      <Form
        submit="Save qualifications"
        onSubmit={async () => {
          const result = await api.PUT('/v1/orgs/{orgId}/coaches/{userId}/qualifications', {
            params: { path: { orgId, userId: coach.userId } },
            body: { qualifications: rows.map((r) => ({ name: r.name, classTypeId: r.classTypeId || null, expiresOn: r.expiresOn || null })) },
          });
          if (!result.data) return errorMessage(result.error, 'Could not save the qualifications');
          onSaved(result.data);
          setSaved(true);
        }}
      >
        {rows.map((r) => (
          <fieldset key={r.key} className="grid gap-3 border-b border-border pb-4 sm:grid-cols-[2fr_1.5fr_1.2fr_auto] sm:items-end">
            <legend className="sr-only">Qualification</legend>
            <Field label="Name" required maxLength={120} placeholder="e.g. First aid" value={r.name} onChange={(event) => change(r.key, { name: event.target.value })} />
            <Select label="Needed for" value={r.classTypeId} onChange={(event) => change(r.key, { classTypeId: event.target.value })}>
              <option value="">Every class</option>
              {choices(r).map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </Select>
            <Field label="Valid until (optional)" type="date" value={r.expiresOn} onChange={(event) => change(r.key, { expiresOn: event.target.value })} />
            <div>
              <Button
                variant="ghost"
                aria-label={`Remove ${r.name || 'qualification'}`}
                onClick={() => {
                  setSaved(false);
                  setRows(rows.filter((x) => x.key !== r.key));
                }}
              >
                Remove
              </Button>
            </div>
          </fieldset>
        ))}
        <Button
          small
          variant="secondary"
          onClick={() => {
            setSaved(false);
            setRows([...rows, { key: Math.max(-1, ...rows.map((r) => r.key)) + 1, name: '', classTypeId: '', expiresOn: '' }]);
          }}
        >
          Add a qualification
        </Button>
        {saved && <Notice tone="success">Qualifications saved.</Notice>}
      </Form>
    </Card>
  );
}
