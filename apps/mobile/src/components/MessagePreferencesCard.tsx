import { useState } from 'react';
import { ActivityIndicator } from 'react-native';
import { Card, ErrorNotice, Muted, Notice, SwitchRow } from '@/components/ui';
import { toApiError, unwrap, type MessagePreferences } from '@/lib/api';
import { useSession } from '@/lib/session';
import { useTheme } from '@/lib/theme';
import type { Query } from '@/lib/useQuery';

type Preference = keyof MessagePreferences;

const SWITCHES: { key: Preference; label: string; hint?: string }[] = [
  { key: 'marketingEmail', label: 'News and offers by email' },
  { key: 'marketingSms', label: 'News and offers by text' },
  { key: 'serviceSms', label: 'Texts about my bookings and payments', hint: 'Such as a canceled class or a payment that did not go through.' },
];

/** What the member receives from this gym. Each switch saves by itself and goes back if that fails. */
export function MessagePreferencesCard({ query, orgId }: { query: Query<MessagePreferences>; orgId: string }) {
  const { color } = useTheme();
  const { api } = useSession();
  /** Choices still being saved, shown right away. */
  const [saving, setSaving] = useState<Partial<MessagePreferences>>({});
  const [failure, setFailure] = useState<string | null>(null);
  const { data } = query;

  const save = async (key: Preference, label: string, value: boolean) => {
    setFailure(null);
    setSaving((s) => ({ ...s, [key]: value }));
    try {
      const saved = await unwrap(api.PATCH('/v1/my/orgs/{orgId}/message-preferences', { params: { path: { orgId } }, body: { [key]: value } }));
      // Only this switch: another one may be saving at the same time.
      query.update((d) => ({ ...d, [key]: saved[key] }));
    } catch (err) {
      setFailure(`“${label}” was not changed. ${toApiError(err).message}`);
    } finally {
      setSaving(({ [key]: _, ...rest }) => rest);
    }
  };

  return (
    <Card>
      <ErrorNotice error={query.error} />
      {!data && query.loading ? <ActivityIndicator accessibilityLabel="Loading your message settings…" color={color.brandInk} /> : null}
      {data
        ? SWITCHES.map(({ key, label, hint }) => (
            <SwitchRow
              key={key}
              label={label}
              hint={hint}
              value={saving[key] ?? data[key]}
              disabled={key in saving}
              onChange={(value) => void save(key, label, value)}
            />
          ))
        : null}
      {failure ? <Notice tone="danger">{failure}</Notice> : null}
      <Muted>Emails about your own bookings and payments always come.</Muted>
    </Card>
  );
}
