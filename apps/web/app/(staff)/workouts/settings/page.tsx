'use client';

import { LOAD_UNITS } from '@openjim/training';
import { useState } from 'react';
import { useTrainingSettings } from '@/components/training-lists';
import { api, failure, newRequestId, type TrainingSettings } from '@/lib/api';
import { useStaff } from '@/lib/session';
import { Button, Card, Checkbox, Field, Form, LoadError, Loading, Notice, PageHeader, Select } from '../../../ui';

export default function TrainingSettingsPage() {
  const { can } = useStaff();
  const settings = useTrainingSettings();
  return (
    <>
      <PageHeader title="Workout settings" />
      <LoadError error={settings.error} onRetry={settings.reload} />
      {!settings.data && !settings.error && <Loading />}
      {settings.data && (
        <fieldset disabled={!can('workout.manage')} className="min-w-0">
          <SettingsForm settings={settings.data} onSaved={settings.set} canSave={can('workout.manage')} />
        </fieldset>
      )}
    </>
  );
}

type Item = { key: string; id?: string; name: string };
const toItems = (list: Array<{ id: string; name: string }>): Item[] => list.map((l) => ({ key: l.id, ...l }));
const toBody = (items: Item[]) => items.filter((i) => i.name.trim()).map(({ id, name }) => (id ? { id, name } : { name }));

function SettingsForm({ settings, onSaved, canSave }: { settings: TrainingSettings; onSaved: (settings: TrainingSettings) => void; canSave: boolean }) {
  const { orgId } = useStaff();
  const [levels, setLevels] = useState(() => toItems(settings.levels));
  const [divisions, setDivisions] = useState(() => toItems(settings.divisions));
  const [saved, setSaved] = useState(false);
  const removed = settings.divisions.filter((d) => !divisions.some((i) => i.id === d.id));
  const fields = (
    <>
      <Card title="Weights and leaderboards">
        <div className="space-y-5">
          <div className="w-40">
            <Select label="Weights in" name="loadUnit" defaultValue={settings.loadUnit}>
              {LOAD_UNITS.map((u) => (
                <option key={u}>{u}</option>
              ))}
            </Select>
          </div>
          <Checkbox
            name="showOnLeaderboards"
            label="Show members on leaderboards unless they opt out"
            hint="Untick to list only members who chose to be shown. Either way, each member can decide for themselves."
            defaultChecked={settings.showOnLeaderboards}
          />
          <Checkbox
            name="levelsFirst"
            label="Rank by level first"
            hint="Every result at the first level below ranks above every result at the second, and so on. Untick to rank by score alone."
            defaultChecked={settings.levelsFirst}
          />
        </div>
      </Card>
      <Card title="Levels">
        <p className="mb-3 text-sm text-muted">How a workout can be done, hardest first. Results keep a level you remove.</p>
        <NameList label="Level" items={levels} onChange={setLevels} ordered />
      </Card>
      <Card title="Leaderboard groups">
        <p className="mb-3 text-sm text-muted">
          Ways to filter a leaderboard, such as “Women”, “Men” or “Masters 40+”. Members choose for themselves which they are in, and nobody is put in one.
        </p>
        <NameList label="Group" items={divisions} onChange={setDivisions} />
        {removed.length > 0 && (
          <div className="mt-3">
            <Notice tone="warning">Saving removes {removed.map((d) => d.name).join(', ')} and who chose to be in it.</Notice>
          </div>
        )}
      </Card>
      {saved && <Notice tone="success">Saved.</Notice>}
    </>
  );
  if (!canSave) return <div className="space-y-6">{fields}</div>;
  return (
    <div onChange={() => setSaved(false)}>
      <Form
        submit="Save settings"
        className="space-y-6"
        onSubmit={async (form) => {
          setSaved(false);
          if (toBody(levels).length === 0) return 'Keep at least one level.';
          const result = await api.PATCH('/v1/orgs/{orgId}/training-settings', {
            params: { path: { orgId } },
            body: {
              loadUnit: LOAD_UNITS.find((u) => u === form.get('loadUnit')),
              showOnLeaderboards: form.get('showOnLeaderboards') === 'on',
              levelsFirst: form.get('levelsFirst') === 'on',
              levels: toBody(levels),
              divisions: toBody(divisions),
            },
          });
          const message = failure(result, 'Could not save the settings');
          if (message) return message;
          onSaved(result.data!);
          setLevels(toItems(result.data!.levels));
          setDivisions(toItems(result.data!.divisions));
          setSaved(true);
        }}
      >
        {fields}
      </Form>
    </div>
  );
}

function NameList({ label, items, onChange, ordered = false }: { label: string; items: Item[]; onChange: (items: Item[]) => void; ordered?: boolean }) {
  const move = (index: number) => {
    const next = [...items];
    [next[index - 1], next[index]] = [next[index]!, next[index - 1]!];
    onChange(next);
  };
  return (
    <div className="max-w-md space-y-2">
      {items.map((item, i) => (
        <div key={item.key} className="flex items-end gap-2">
          <div className="min-w-0 flex-1">
            <Field label={`${label} ${i + 1}`} maxLength={40} value={item.name} onChange={(e) => onChange(items.map((x) => (x.key === item.key ? { ...x, name: e.target.value } : x)))} />
          </div>
          {ordered && (
            <Button variant="secondary" disabled={i === 0} aria-label={`Move ${item.name || 'this level'} up`} onClick={() => move(i)}>
              ↑
            </Button>
          )}
          <Button variant="secondary" aria-label={`Remove ${item.name || `this ${label.toLowerCase()}`}`} onClick={() => onChange(items.filter((x) => x.key !== item.key))}>
            ×
          </Button>
        </div>
      ))}
      <Button small variant="secondary" disabled={items.length >= 20} onClick={() => onChange([...items, { key: newRequestId(), name: '' }])}>
        Add a {label.toLowerCase()}
      </Button>
    </div>
  );
}
