import { describeScoring, formatLoad, formatPrescribedSets, formatScore, PART_KIND_LABELS } from '@openjim/training';
import { useRouter } from 'expo-router';
import type { ReactNode } from 'react';
import { Text, View } from 'react-native';
import { Badge, Button, Card, Muted } from '@/components/ui';
import type { MyWorkout, MyWorkoutPart, WorkoutPart } from '@/lib/api';
import { makeStyles } from '@/lib/theme';

/** The parts of a workout with the member's own weights and results. */
export function WorkoutParts({ workout, today }: { workout: MyWorkout; today: string }) {
  const styles = useStyles();
  return (
    <>
      {workout.description ? <Text style={styles.text}>{workout.description}</Text> : null}
      {workout.parts.map((part) => (
        <Part key={part.id} part={part} date={workout.date} open={workout.date <= today} />
      ))}
    </>
  );
}

function Part({ part, date, open }: { part: MyWorkoutPart; date: string; open: boolean }) {
  const styles = useStyles();
  const router = useRouter();
  const result = part.myResult;
  const max = part.percentOf;
  return (
    <PartView
      part={part}
      workingLoads={part.workingLoads}
      note={
        max ? (
          <Muted>
            {max.estimatedFrom
              ? `Based on an estimated 1-rep max, from ${formatLoad(max.estimatedFrom)} × ${max.estimatedFrom.reps}.`
              : `Based on your 1-rep max of ${formatLoad(max)}.`}
          </Muted>
        ) : part.prescription.some((s) => s.percent !== null) ? (
          <Muted>Log or add a {part.movement?.name} lift to see your weights here.</Muted>
        ) : null
      }
    >
      {result ? (
        <View style={styles.result}>
          <Text style={styles.score}>{formatScore(result.score)}</Text>
          {result.level ? <Badge label={result.level.name} /> : null}
          {result.private ? <Badge label="Private" /> : null}
        </View>
      ) : null}
      {result?.note ? <Muted>{result.note}</Muted> : null}
      {open && part.scoring !== 'none' ? (
        <View style={styles.actions}>
          <Button
            label={result ? 'Edit result' : 'Log result'}
            accessibilityLabel={`${result ? 'Edit result' : 'Log result'}, ${part.title}`}
            variant={result ? 'secondary' : 'primary'}
            style={styles.action}
            onPress={() => router.push({ pathname: '/log/[partId]', params: { partId: part.id, date } })}
          />
          <Button
            label="Leaderboard"
            accessibilityLabel={`Leaderboard, ${part.title}`}
            variant="secondary"
            style={styles.action}
            onPress={() => router.push({ pathname: '/leaderboard/[partId]', params: { partId: part.id } })}
          />
        </View>
      ) : null}
    </PartView>
  );
}

/** A part as it is read before class. `note` goes below the prescription, `children` below everything. */
export function PartView({ part, workingLoads, note, children }: { part: WorkoutPart; workingLoads?: MyWorkoutPart['workingLoads']; note?: ReactNode; children?: ReactNode }) {
  const styles = useStyles();
  const about = [part.movement?.name !== part.title && part.movement?.name, part.benchmark && `Benchmark: ${part.benchmark.name}`, part.scoring !== 'none' && describeScoring(part)];
  return (
    <Card>
      <View>
        <Text style={styles.kind}>{PART_KIND_LABELS[part.kind]}</Text>
        <Text accessibilityRole="header" style={styles.title}>
          {part.title}
        </Text>
        {about.some(Boolean) ? <Muted>{about.filter(Boolean).join(' · ')}</Muted> : null}
      </View>
      {part.prescription.map((line, i) => (
        <Text key={i} style={styles.sets}>
          {formatPrescribedSets(line, workingLoads?.[i])}
        </Text>
      ))}
      {note}
      {part.description ? <Text style={styles.text}>{part.description}</Text> : null}
      {part.levels.some((l) => l.description)
        ? part.levels.map((l) => (
            <Text key={l.levelId} style={styles.text}>
              <Text style={styles.sets}>{l.name}</Text> {l.description ?? 'As agreed with your coach'}
            </Text>
          ))
        : null}
      {children}
    </Card>
  );
}

const useStyles = makeStyles(({ color, space, type, font }) => ({
  kind: { fontSize: font.size.sm, color: color.textMuted, fontWeight: '600' },
  title: { ...type.heading, color: color.text },
  sets: { fontSize: font.size.md, fontWeight: '600', color: color.text },
  text: { fontSize: font.size.md, color: color.text, lineHeight: 22 },
  result: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: space.sm, marginTop: space.xs },
  score: { ...type.heading, color: color.text },
  actions: { flexDirection: 'row', gap: space.sm, marginTop: space.xs },
  action: { flex: 1 },
}));
