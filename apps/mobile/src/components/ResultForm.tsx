import {
  describeRecord,
  describeScoring,
  DISTANCE_UNITS,
  formatPrescribedSets,
  LOAD_UNITS,
  loadNumber,
  readDraft,
  startDraft,
  type DistanceUnit,
  type LoadUnit,
  type ScoreDraft,
} from '@openjim/training';
import { uuid } from 'expo';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Text, View } from 'react-native';
import { Segments } from '@/components/Segments';
import { Button, ErrorNotice, Field, Muted, Notice, Screen, SwitchRow } from '@/components/ui';
import type { MyWorkoutPart, RecordMade, WorkoutPart } from '@/lib/api';
import { confirm } from '@/lib/confirm';
import { makeStyles } from '@/lib/theme';
import { useAction } from '@/lib/useAction';

type Part = WorkoutPart & { workingLoads?: MyWorkoutPart['workingLoads'] };
type StoredResult = NonNullable<MyWorkoutPart['myResult']>;
export type ResultFields = Pick<StoredResult, 'score' | 'note'> & { levelId: string | null; private?: boolean };

/** A screen to enter, change or delete one result: a member's own, or with `forPerson` someone else's by their coach. */
export function ResultForm({
  part,
  loadUnit,
  stored,
  forPerson,
  onSave,
  onDelete,
}: {
  part: Part;
  loadUnit: LoadUnit;
  stored: StoredResult | null;
  /** Whose result a coach enters. Whether it stays private is then left to them. */
  forPerson?: string;
  /** `requestId` stays the same however often this form is saved. */
  onSave: (fields: ResultFields, result: StoredResult | null, requestId: string) => Promise<RecordMade[]>;
  onDelete: (result: StoredResult) => Promise<unknown>;
}) {
  const styles = useStyles();
  const router = useRouter();
  const { busy, error, run, clearError } = useAction();
  // What was there when the screen opened; a reload in the background must not change the form under anyone's fingers.
  const [result] = useState(stored);
  // One id per opened form, so that saving again after a lost answer does not log twice.
  const [requestId] = useState(() => uuid.v4());
  const [draft, setDraft] = useState(() => startDraft(part, loadUnit, result?.score));
  const [levelId, setLevelId] = useState(result?.level?.id ?? null);
  const [note, setNote] = useState(result?.note ?? '');
  const [isPrivate, setPrivate] = useState(result?.private ?? false);
  const [problem, setProblem] = useState<string | null>(null);
  const [made, setMade] = useState<RecordMade[] | null>(null);
  const change = (fields: Partial<ScoreDraft>) => {
    setProblem(null);
    setDraft((d) => ({ ...d, ...fields }));
  };

  if (made) {
    const improved = made.some((r) => r.kind === 'improved');
    return (
      <Screen>
        <Notice tone={improved ? 'success' : 'brand'} title={improved ? (forPerson ? `A new record for ${forPerson}` : 'You set a new record') : 'Saved'}>
          {made.map(describeRecord).join('\n')}
        </Notice>
        <Button label="Done" onPress={() => router.back()} />
      </Screen>
    );
  }

  const save = () => {
    clearError();
    const read = readDraft(part.scoring, draft);
    if (read.error !== undefined) return setProblem(read.error);
    if (part.levels.length > 0 && !levelId) return setProblem('Choose a level.');
    setProblem(null);
    void run('save', async () => {
      const records = await onSave({ score: read.score, levelId, note: note.trim() || null, ...(forPerson ? {} : { private: isPrivate }) }, result, requestId);
      if (records.length > 0) setMade(records);
      else router.back();
    });
  };

  const remove = async () => {
    const ok = await confirm({ title: 'Delete this result?', message: 'Records it made go back to the best of the remaining results.', confirmLabel: 'Delete result' });
    if (!ok) return;
    void run('delete', async () => {
      await onDelete(result!);
      router.back();
    });
  };

  return (
    <Screen>
      <View>
        <Text accessibilityRole="header" style={styles.title}>
          {part.title}
        </Text>
        {forPerson ? <Text style={styles.person}>{forPerson}</Text> : null}
        <Muted>{describeScoring(part)}</Muted>
        {part.prescription.map((line, i) => (
          <Muted key={i}>{formatPrescribedSets(line, part.workingLoads?.[i])}</Muted>
        ))}
      </View>
      <ScoreFields part={part} draft={draft} onChange={change} />
      {part.levels.length > 0 ? (
        <View style={styles.group}>
          <Text style={styles.label}>Level</Text>
          <Segments
            label="Level"
            options={part.levels.map((l) => ({ id: l.levelId, name: l.name }))}
            value={levelId}
            onChange={(id) => {
              setProblem(null);
              setLevelId(id);
            }}
          />
        </View>
      ) : null}
      <Field label="Notes (optional)" value={note} onChangeText={setNote} multiline maxLength={2000} style={styles.note} />
      {forPerson ? null : <SwitchRow label="Keep private" hint="Only you and your coaches see it. It is left off the leaderboard." value={isPrivate} onChange={setPrivate} />}
      {problem ? <Notice tone="danger">{problem}</Notice> : null}
      <ErrorNotice error={error} />
      <Button label="Save result" busyLabel="Saving…" busy={busy === 'save'} disabled={busy !== null} onPress={save} />
      {result ? <Button label="Delete result" busyLabel="Deleting…" variant="danger" busy={busy === 'delete'} disabled={busy !== null} onPress={() => void remove()} /> : null}
    </Screen>
  );
}

function ScoreFields({ part, draft, onChange }: { part: Part; draft: ScoreDraft; onChange: (fields: Partial<ScoreDraft>) => void }) {
  const styles = useStyles();
  const box = (key: 'minutes' | 'seconds' | 'repsLeft' | 'rounds' | 'reps' | 'calories' | 'distance', label: string, { decimal = false, first = false } = {}) => (
    <View style={styles.cell}>
      <Field label={label} keyboardType={decimal ? 'decimal-pad' : 'number-pad'} autoFocus={first} selectTextOnFocus value={draft[key]} onChangeText={(value) => onChange({ [key]: value })} />
    </View>
  );
  switch (part.scoring) {
    case 'time':
      return (
        <>
          {draft.capped ? (
            <View style={styles.line}>{box('repsLeft', 'Reps left (optional)')}</View>
          ) : (
            <View style={styles.line}>
              {box('minutes', 'Minutes', { first: true })}
              {box('seconds', 'Seconds', { decimal: true })}
            </View>
          )}
          {part.timeCapSeconds !== null ? <SwitchRow label="Time ran out" value={draft.capped} onChange={(capped) => onChange({ capped })} /> : null}
        </>
      );
    case 'rounds_reps':
      return (
        <View style={styles.line}>
          {box('rounds', 'Full rounds', { first: true })}
          {box('reps', 'Extra reps')}
        </View>
      );
    case 'load':
      return <LoadFields part={part} draft={draft} onChange={onChange} />;
    case 'reps':
      return <View style={styles.line}>{box('reps', 'Reps', { first: true })}</View>;
    case 'calories':
      return <View style={styles.line}>{box('calories', 'Calories', { first: true })}</View>;
    case 'distance':
      return (
        <>
          <View style={styles.line}>{box('distance', 'Distance', { decimal: true, first: true })}</View>
          <Segments<DistanceUnit>
            label="Unit"
            options={DISTANCE_UNITS.map((id) => ({ id, name: id }))}
            value={draft.distanceUnit}
            onChange={(distanceUnit) => onChange({ distanceUnit })}
          />
        </>
      );
    case 'pass_fail':
      return (
        <Segments
          label="Result"
          options={[
            { id: 'yes', name: 'Completed' },
            { id: 'no', name: 'Not completed' },
          ]}
          value={draft.passed ? 'yes' : 'no'}
          onChange={(id) => onChange({ passed: id === 'yes' })}
        />
      );
    case 'none':
      return null;
  }
}

function LoadFields({ part, draft, onChange }: { part: Part; draft: ScoreDraft; onChange: (fields: Partial<ScoreDraft>) => void }) {
  const styles = useStyles();
  const set = (index: number, fields: Partial<ScoreDraft['sets'][number]>) => onChange({ sets: draft.sets.map((s, i) => (i === index ? { ...s, ...fields } : s)) });
  return (
    <>
      {draft.sets.map((s, i) => {
        const target = part.workingLoads?.[i];
        return (
          <View key={i} style={styles.line}>
            <View style={styles.reps}>
              <Field label="Reps" accessibilityLabel={`Reps, set ${i + 1}`} keyboardType="number-pad" selectTextOnFocus value={s.reps} onChangeText={(reps) => set(i, { reps })} />
            </View>
            <View style={styles.cell}>
              <Field
                label={`Weight (${draft.loadUnit})`}
                accessibilityLabel={`Weight (${draft.loadUnit}), set ${i + 1}`}
                keyboardType="decimal-pad"
                autoFocus={i === 0}
                selectTextOnFocus
                placeholder={target?.unit === draft.loadUnit ? loadNumber(target.grams, target.unit) : undefined}
                value={s.load}
                onChangeText={(load) => set(i, { load })}
              />
            </View>
            {draft.sets.length > 1 ? (
              <Button label="×" accessibilityLabel={`Remove set ${i + 1}`} variant="secondary" onPress={() => onChange({ sets: draft.sets.filter((_, n) => n !== i) })} />
            ) : null}
          </View>
        );
      })}
      <View style={[styles.line, styles.between]}>
        <Button
          label="Add set"
          variant="secondary"
          disabled={draft.sets.length >= 50}
          onPress={() => onChange({ sets: [...draft.sets, { ...(draft.sets.at(-1) ?? { reps: '1', load: '' }) }] })}
        />
        <Segments<LoadUnit> label="Unit" options={LOAD_UNITS.map((id) => ({ id, name: id }))} value={draft.loadUnit} onChange={(unit) => onChange({ loadUnit: unit })} />
      </View>
    </>
  );
}

const useStyles = makeStyles(({ color, space, type, font }) => ({
  title: { ...type.title, color: color.text },
  person: { fontSize: font.size.lg, fontWeight: '600', color: color.text },
  label: { fontSize: font.size.sm, fontWeight: '600', color: color.text },
  group: { gap: space.xs },
  line: { flexDirection: 'row', alignItems: 'flex-end', gap: space.sm },
  between: { justifyContent: 'space-between' },
  cell: { flex: 1 },
  reps: { width: 84 },
  note: { minHeight: 80, textAlignVertical: 'top' },
}));
