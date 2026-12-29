import { PUSH_KINDS, type PushKind } from '@openjim/contracts/push';
import { useState } from 'react';
import { unwrap, type PushPreferences } from '@/lib/api';
import type { Mode } from '@/lib/mode';
import { useNotifications } from '@/lib/notifications';
import { useSession } from '@/lib/session';
import { useAction } from '@/lib/useAction';
import { useQuery } from '@/lib/useQuery';
import { Button, Card, ErrorNotice, Muted, Notice, SectionTitle, SwitchRow } from './ui';

/** Notifications on this phone, and what this gym's are about. Nothing at all where there cannot be any. */
export function NotificationsCard({ as, orgId, gymName }: { as: Mode; orgId: string; gymName: string }) {
  const { possible, permission, on, turnOn, turnOff, openSettings } = useNotifications();
  const { busy, error, run } = useAction();
  if (!possible) return null;
  return (
    <>
      <SectionTitle>Notifications</SectionTitle>
      <Card>
        {permission === 'blocked' ? (
          <Notice action={<Button label="Open phone settings" variant="secondary" onPress={() => void run('settings', openSettings)} />}>
            Your phone does not let this app show notifications. You can allow them in its settings.
          </Notice>
        ) : (
          <SwitchRow
            label="Notifications on this phone"
            hint="From all your gyms, until you sign out here."
            value={busy === 'on' || (on && busy !== 'off')}
            disabled={busy !== null}
            onChange={(value) => void run(value ? 'on' : 'off', value ? turnOn : turnOff)}
          />
        )}
        <ErrorNotice error={error} />
        {on ? <Kinds as={as} orgId={orgId} gymName={gymName} /> : null}
      </Card>
    </>
  );
}

function Kinds({ as, orgId, gymName }: { as: Mode; orgId: string; gymName: string }) {
  const { api } = useSession();
  const { error, run } = useAction();
  const [saving, setSaving] = useState<{ kind: PushKind; value: boolean } | null>(null);
  const params = { params: { path: { orgId } } };
  const query = useQuery<PushPreferences>(`push-preferences:${as}:${orgId}`, () =>
    as === 'staff' ? unwrap(api.GET('/v1/orgs/{orgId}/push-preferences', params)) : unwrap(api.GET('/v1/my/orgs/{orgId}/push-preferences', params)),
  );
  const { data } = query;
  const kinds: Partial<Record<PushKind, { label: string; description: string }>> = PUSH_KINDS[as];

  const save = async (kind: PushKind, value: boolean) => {
    setSaving({ kind, value });
    await run(kind, async () => {
      const change = { ...params, body: { [kind]: value } };
      const saved: PushPreferences =
        as === 'staff' ? await unwrap(api.PATCH('/v1/orgs/{orgId}/push-preferences', change)) : await unwrap(api.PATCH('/v1/my/orgs/{orgId}/push-preferences', change));
      query.update(() => saved);
    });
    setSaving(null);
  };

  return (
    <>
      <ErrorNotice error={query.error} />
      {data ? <Muted>From {gymName}, about:</Muted> : null}
      {data
        ? (Object.keys(kinds) as PushKind[]).map((kind) => (
            <SwitchRow
              key={kind}
              label={kinds[kind]!.label}
              hint={`${kinds[kind]!.description}.`}
              value={saving?.kind === kind ? saving.value : data[kind] === true}
              disabled={saving !== null}
              onChange={(value) => void save(kind, value)}
            />
          ))
        : null}
      <ErrorNotice error={error} />
      <Muted>Switching one off here does not stop emails about it.</Muted>
    </>
  );
}
