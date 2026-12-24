import { describeRecord, LOAD_UNITS, parseDecimal, parseLoad, type LoadUnit } from '@openjim/training';
import { uuid } from 'expo';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { DateField } from '@/components/DateField';
import { Segments } from '@/components/Segments';
import { Button, Choice, Empty, ErrorNotice, Field, Loading, Notice, Screen } from '@/components/ui';
import { unwrap, type RecordMade } from '@/lib/api';
import { useGym } from '@/lib/gym';
import { useSession } from '@/lib/session';
import { theme } from '@/lib/theme';
import { useAction } from '@/lib/useAction';
import { useQuery } from '@/lib/useQuery';

const MATCHES = 8;

export default function AddLiftScreen() {
  const { api } = useSession();
  const { orgId } = useGym();
  const router = useRouter();
  const { busy, error, run } = useAction();
  const [requestId] = useState(() => uuid.v4());
  const [search, setSearch] = useState('');
  const [movement, setMovement] = useState<{ id: string; name: string } | null>(null);
  const [reps, setReps] = useState('1');
  const [load, setLoad] = useState('');
  const [chosenUnit, setUnit] = useState<LoadUnit | null>(null);
  const [day, setDay] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [made, setMade] = useState<RecordMade[] | null>(null);
  const query = useQuery(`add-lift:${orgId}`, async () => {
    const params = { params: { path: { orgId } } };
    const [training, movements] = await Promise.all([unwrap(api.GET('/v1/my/orgs/{orgId}/training', params)), unwrap(api.GET('/v1/my/orgs/{orgId}/movements', params))]);
    return { training, movements };
  });
  if (query.loading) return <Loading />;
  if (!query.data) {
    return (
      <Screen>
        <ErrorNotice error={query.error} action={<Button label="Try again" variant="secondary" onPress={() => void query.reload()} />} />
      </Screen>
    );
  }
  if (made) {
    return (
      <Screen>
        <Notice tone="success" title="Lift added">
          {made.map(describeRecord).join('\n')}
        </Notice>
        <Button label="Done" onPress={() => router.back()} />
      </Screen>
    );
  }
  const { training, movements } = query.data;
  const unit = chosenUnit ?? training.loadUnit;
  const performedOn = day ?? training.today;
  const words = search.trim().toLowerCase();
  const found = movements.filter((m) => m.name.toLowerCase().includes(words)).slice(0, MATCHES);

  const save = () => {
    const count = parseDecimal(reps, 0);
    const grams = parseLoad(load, unit);
    if (!movement) return setProblem('Choose a movement.');
    if (!count) return setProblem('Enter the reps as a whole number.');
    if (grams === null) return setProblem('Enter the weight as a number.');
    setProblem(null);
    void run('save', async () => {
      const { records } = await unwrap(
        api.POST('/v1/my/orgs/{orgId}/lifts', { params: { path: { orgId } }, body: { requestId, movementId: movement.id, reps: count, grams, unit, performedOn } }),
      );
      if (records.length > 0) setMade(records);
      else router.back();
    });
  };

  return (
    <Screen>
      {movement ? (
        <View style={styles.line}>
          <Text style={[styles.name, styles.grow]}>{movement.name}</Text>
          <Button label="Change" accessibilityLabel="Change the movement" variant="link" onPress={() => setMovement(null)} />
        </View>
      ) : (
        <>
          <Field label="Movement" placeholder="Search, for example squat" autoFocus autoCorrect={false} value={search} onChangeText={setSearch} />
          <View accessibilityRole="radiogroup" style={styles.list}>
            {found.map((m) => (
              <Choice key={m.id} label={m.name} selected={false} onPress={() => setMovement(m)} />
            ))}
          </View>
          {found.length === 0 ? <Empty title="No movement matches">Ask your gym to add it.</Empty> : null}
        </>
      )}
      <View style={styles.line}>
        <View style={styles.reps}>
          <Field label="Reps" keyboardType="number-pad" selectTextOnFocus value={reps} onChangeText={setReps} />
        </View>
        <View style={styles.grow}>
          <Field label={`Weight (${unit})`} keyboardType="decimal-pad" value={load} onChangeText={setLoad} />
        </View>
        <Segments label="Unit" options={LOAD_UNITS.map((id) => ({ id, name: id }))} value={unit} onChange={setUnit} />
      </View>
      <DateField label="Date" value={performedOn} today={training.today} max={training.today} onChange={setDay} />
      {problem ? <Notice tone="danger">{problem}</Notice> : null}
      <ErrorNotice error={error} />
      <Button label="Add lift" busyLabel="Adding…" busy={busy === 'save'} onPress={save} />
    </Screen>
  );
}

const { color, space, font } = theme;
const styles = StyleSheet.create({
  line: { flexDirection: 'row', alignItems: 'flex-end', gap: space.sm },
  grow: { flex: 1 },
  reps: { width: 72 },
  name: { fontSize: font.size.lg, fontWeight: '700', color: color.text, paddingBottom: space.sm },
  list: { gap: space.sm },
});
