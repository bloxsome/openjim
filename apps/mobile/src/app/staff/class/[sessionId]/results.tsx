import { describeScoring, formatScore } from '@openjim/training';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { ClassGone } from '@/components/staff/ClassGone';
import { Segments } from '@/components/Segments';
import { Badge, Empty, ErrorNotice, Loading, Muted, Screen, SectionTitle } from '@/components/ui';
import { unwrap } from '@/lib/api';
import { fullName } from '@/lib/format';
import { useSession } from '@/lib/session';
import { spoken } from '@/lib/spoken';
import { useStaff } from '@/lib/staff';
import { partsToLog } from '@/lib/staffClasses';
import { makeStyles } from '@/lib/theme';
import { useNow } from '@/lib/useNow';
import { useQuery } from '@/lib/useQuery';
import { useClassWorkout, useStaffClass } from '@/lib/useStaffClass';

/** Everyone booked into a class with their result for one part of the day's workout. */
export default function ClassResultsScreen() {
  const styles = useStyles();
  const { sessionId } = useLocalSearchParams<{ sessionId: string }>();
  const { api } = useSession();
  const { orgId } = useStaff();
  const router = useRouter();
  const now = useNow();
  const [chosen, setChosen] = useState<string>();
  const found = useStaffClass(sessionId);
  const workout = useClassWorkout(sessionId);
  const workoutId = workout.data?.id;
  const results = useQuery(`class-results:${orgId}:${workoutId ?? ''}`, async () =>
    workoutId ? unwrap(api.GET('/v1/orgs/{orgId}/workouts/{workoutId}/results', { params: { path: { orgId, workoutId } } })) : [],
  );

  if (found.loading || workout.loading) return <Loading />;
  if (!found.data) return <ClassGone query={found} />;
  const people = (found.data.roster ?? [])
    .filter((r) => r.status === 'booked')
    .map((r) => r.person)
    .sort((a, b) => fullName(a).localeCompare(fullName(b)));
  const parts = partsToLog(workout.data, found.data.session, now);
  const part = parts.find((p) => p.id === chosen) ?? parts[0];
  const resultOf = (personId: string) => results.data?.find((r) => r.person.id === personId && r.partId === part?.id);

  return (
    <Screen refreshing={results.refreshing} onRefresh={() => void Promise.all([results.refresh(), found.reload(), workout.reload()])}>
      <ErrorNotice error={found.error ?? workout.error ?? results.error} />
      {part ? (
        <>
          {parts.length > 1 ? <Segments label="Part" options={parts.map((p) => ({ id: p.id, name: p.title }))} value={part.id} onChange={setChosen} /> : null}
          <SectionTitle>{part.title}</SectionTitle>
          <Muted>
            {describeScoring(part)}
            {results.data ? ` · ${people.filter((p) => resultOf(p.id)).length} of ${people.length} entered` : ''}
          </Muted>
          {people.length === 0 ? <Empty title="Nobody is booked yet">Results are entered per person. Add someone from the class screen, or come back once people have booked.</Empty> : null}
          {people.map((person) => {
            const result = resultOf(person.id);
            return (
              <Pressable
                key={person.id}
                accessibilityRole="button"
                accessibilityLabel={spoken(fullName(person), result?.level?.name, result?.private && 'Private', result ? formatScore(result.score) : 'Log result', result && 'change')}
                // Until the results are known, a tap could start a second one for someone who has one.
                disabled={!results.data}
                onPress={() => router.push({ pathname: '/staff/class/[sessionId]/result', params: { sessionId, partId: part.id, personId: person.id } })}
                style={({ pressed }) => [styles.row, pressed && styles.pressed]}
              >
                <View style={styles.who}>
                  <Text style={styles.name}>{fullName(person)}</Text>
                  {result?.level || result?.private ? (
                    <View style={styles.badges}>
                      {result.level ? <Badge label={result.level.name} /> : null}
                      {result.private ? <Badge label="Private" /> : null}
                    </View>
                  ) : null}
                </View>
                <Text style={result ? styles.score : styles.log}>{result ? formatScore(result.score) : 'Log'}</Text>
              </Pressable>
            );
          })}
        </>
      ) : (
        <Empty title="Nothing to log for this class">Results can be entered from the day of the class, once members can see its workout.</Empty>
      )}
    </Screen>
  );
}

const useStyles = makeStyles(({ color, radius, space, font }) => ({
  row: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    backgroundColor: color.surface,
    borderColor: color.border,
    borderWidth: 1,
    borderRadius: radius.lg,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
  },
  pressed: { opacity: 0.75 },
  who: { flex: 1, gap: space.xs },
  name: { fontSize: font.size.md, fontWeight: '600', color: color.text },
  badges: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  score: { fontSize: font.size.md, fontWeight: '700', color: color.text },
  log: { fontSize: font.size.md, fontWeight: '600', color: color.brandInk },
}));
