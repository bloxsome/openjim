import { useState, type ReactNode } from 'react';
import { Text, View } from 'react-native';
import { Card, ErrorNotice, Field, Muted } from '@/components/ui';
import { unwrap, type Person } from '@/lib/api';
import { fullName } from '@/lib/format';
import { useSession } from '@/lib/session';
import { useStaff } from '@/lib/staff';
import { makeStyles } from '@/lib/theme';
import { useDebounced } from '@/lib/useDebounced';
import { useQuery } from '@/lib/useQuery';

const SHOWN = 20;

/** Finds people by name or email. `action` is what can be done with each of them. */
export function PersonSearch({ action }: { action: (person: Person) => ReactNode }) {
  const styles = useStyles();
  const { api } = useSession();
  const { orgId } = useStaff();
  const [q, setQ] = useState('');
  const typed = q.trim();
  const search = useDebounced(typed);
  const wanted = typed.length >= 2 && search.length >= 2;
  const people = useQuery<Person[]>(`people:${orgId}:${wanted ? search : ''}`, async () =>
    wanted ? unwrap(api.GET('/v1/orgs/{orgId}/people', { params: { path: { orgId }, query: { q: search, limit: SHOWN } } })) : [],
  );
  const found = wanted ? (people.data ?? []) : [];
  return (
    <>
      <Field label="Find a person" placeholder="Name or email" value={q} onChangeText={setQ} maxLength={100} autoCapitalize="none" autoCorrect={false} autoComplete="off" />
      {wanted ? <ErrorNotice error={people.error} /> : null}
      {wanted && people.loading ? <Muted>Searching…</Muted> : null}
      {wanted && people.data?.length === 0 ? <Muted>Nobody matches “{search}”.</Muted> : null}
      {found.map((person) => (
        <Card key={person.id}>
          <View style={styles.who}>
            <Text style={styles.name}>{fullName(person)}</Text>
            <Muted>{person.email ?? 'No email'}</Muted>
          </View>
          {action(person)}
        </Card>
      ))}
      {found.length === SHOWN ? <Muted>Only the first {SHOWN} are shown. Type more of the name.</Muted> : null}
    </>
  );
}

const useStyles = makeStyles(({ color, font }) => ({
  who: { gap: 2 },
  name: { fontSize: font.size.md, fontWeight: '600', color: color.text },
}));
