import { useIsFocused, useRouter } from 'expo-router';
import { useState } from 'react';
import { PersonSearch } from '@/components/staff/PersonSearch';
import { Scanner } from '@/components/Scanner';
import { Button, Card, ErrorNotice, Field, Muted, Screen } from '@/components/ui';
import { unwrap } from '@/lib/api';
import { fullName } from '@/lib/format';
import { useSession } from '@/lib/session';
import { useStaff } from '@/lib/staff';
import { useAction } from '@/lib/useAction';

/** Finds the person standing at the desk: by the code on their phone, by their card, or by name. */
export default function FindScreen() {
  const { api } = useSession();
  const { orgId, can } = useStaff();
  const router = useRouter();
  const focused = useIsFocused();
  const [camera, setCamera] = useState(false);
  const [code, setCode] = useState('');
  const { busy, error, run, clearError } = useAction();

  const open = (person: { id: string; firstName: string; lastName: string }) =>
    router.push({ pathname: '/staff/person/[personId]', params: { personId: person.id, firstName: person.firstName, lastName: person.lastName } });

  const lookUp = (value: string) =>
    run('scan', async () => {
      const person = await unwrap(api.POST('/v1/orgs/{orgId}/checkins/scan', { params: { path: { orgId } }, body: { value } }));
      setCode('');
      open(person);
    });

  return (
    <Screen>
      {can('attendance.manage') ? (
        <Card>
          {/* Only while this screen is in front, so that the camera is off elsewhere and on again for the next in line. */}
          {camera && focused ? <Scanner active={busy === null} onRead={(value) => void lookUp(value)} /> : null}
          {camera ? <ErrorNotice error={error} /> : null}
          <Button
            label={camera ? 'Turn camera off' : 'Scan with the camera'}
            variant={camera ? 'secondary' : 'primary'}
            onPress={() => {
              clearError();
              setCamera(!camera);
            }}
          />
          <Muted>Reads the check-in code in a member’s app, and their card or key tag.</Muted>
          <Field
            label="Code or card number"
            value={code}
            onChangeText={setCode}
            maxLength={256}
            autoCapitalize="characters"
            autoCorrect={false}
            autoComplete="off"
            returnKeyType="go"
            onSubmitEditing={() => code.trim() && void lookUp(code.trim())}
          />
          {camera ? null : <ErrorNotice error={error} />}
          <Button label="Look up" busyLabel="Looking up…" variant="secondary" busy={busy === 'scan'} disabled={code.trim() === ''} onPress={() => void lookUp(code.trim())} />
        </Card>
      ) : null}
      {can('people.read') ? <PersonSearch action={(p) => <Button label="Open" accessibilityLabel={`Open ${fullName(p)}`} variant="secondary" onPress={() => open(p)} />} /> : null}
    </Screen>
  );
}
