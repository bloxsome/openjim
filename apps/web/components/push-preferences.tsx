'use client';

import { PUSH_KINDS, type MemberPushKind, type StaffPushKind } from '@openjim/contracts/push';
import { useId } from 'react';
import { api, failure, type ApiResult, type PushPreferences, type StaffPushPreferences } from '@/lib/api';
import { useLoad, type Loaded } from '@/lib/hooks';
import { useMembership, useStaff } from '@/lib/session';
import { Card, ErrorNote, Switch } from '@/app/ui';

/** Whether this server sends notifications. Where it does not, there is nothing to choose. */
const useDevice = () => useLoad<{ service: string | null }>(() => api.GET('/v1/me/device'), []);

const WHERE = 'They come to phones where you are signed in to the app and have allowed notifications.';

function Switches<K extends string>({
  kinds,
  about,
  preferences,
  save,
}: {
  kinds: K[];
  about: Record<K, { label: string; description: string }>;
  preferences: Loaded<Record<K, boolean>>;
  save: (change: Partial<Record<K, boolean>>) => Promise<ApiResult<Record<K, boolean>>>;
}) {
  const { data } = preferences;
  if (!data) return null;
  return kinds.map((kind) => (
    <Switch
      key={kind}
      label={about[kind].label}
      hint={`${about[kind].description}.`}
      checked={data[kind]}
      onChange={async (on) => {
        const change: Partial<Record<K, boolean>> = {};
        change[kind] = on;
        const result = await save(change);
        const message = failure(result, 'Could not save this');
        if (message) return message;
        preferences.set(result.data!);
      }}
    />
  ));
}

const MEMBER_KINDS: MemberPushKind[] = ['reminders', 'bookings', 'membership', 'messages'];

/** What the gym's news on a member's phone is about. They are the account's own, and hold for its children too. */
export function MemberPushSwitches() {
  const { orgId } = useMembership();
  const title = useId();
  const path = { orgId };
  const device = useDevice();
  const preferences = useLoad<PushPreferences>(() => api.GET('/v1/my/orgs/{orgId}/push-preferences', { params: { path } }), [orgId]);
  if (!device.data?.service || !preferences.data) return <ErrorNote>{device.error ?? preferences.error}</ErrorNote>;
  return (
    <section aria-labelledby={title} className="space-y-4 border-t border-border pt-4">
      <h3 id={title} className="font-semibold">
        Notifications in the app
      </h3>
      <Switches
        kinds={MEMBER_KINDS}
        about={PUSH_KINDS.member}
        preferences={preferences}
        save={(body) => api.PATCH('/v1/my/orgs/{orgId}/push-preferences', { params: { path }, body })}
      />
      <p className="text-xs text-muted">{WHERE}</p>
    </section>
  );
}

/** What a member of staff hears about on their phone: only the kinds their role or coaching can bring them. */
export function StaffPushCard() {
  const { orgId, can, membership } = useStaff();
  const path = { orgId };
  const device = useDevice();
  const kinds: StaffPushKind[] = [
    // Whoever plans the schedule hears when nobody takes over a class.
    ...(membership.coach || can('schedule.manage') ? (['cover'] as const) : []),
    ...(membership.coach ? (['coaching'] as const) : []),
    ...(can('inbox.read') && can('inbox.reply') ? (['inbox'] as const) : []),
  ];
  const wanted = kinds.length > 0 && !!device.data?.service;
  const preferences = useLoad<StaffPushPreferences>(wanted ? () => api.GET('/v1/orgs/{orgId}/push-preferences', { params: { path } }) : null, [orgId, wanted]);
  if (!wanted || (!preferences.data && !preferences.error)) return null;
  return (
    <Card title="My notifications">
      <div className="space-y-4">
        <p className="text-sm text-muted">What the app tells you on your own phone. Nobody else is affected.</p>
        <ErrorNote>{preferences.error}</ErrorNote>
        <Switches kinds={kinds} about={PUSH_KINDS.staff} preferences={preferences} save={(body) => api.PATCH('/v1/orgs/{orgId}/push-preferences', { params: { path }, body })} />
        <p className="text-xs text-muted">{WHERE}</p>
      </div>
    </Card>
  );
}
