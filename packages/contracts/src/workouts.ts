import { DISTANCE_UNITS, LOAD_UNITS, MAX_GRAMS, MAX_MILLIMETRES, MAX_MILLISECONDS, PART_KINDS, SCORINGS } from '@openjim/training';
import { z } from 'zod';

const id = z.uuid();
const isoDate = z.iso.date();
const localTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use 24-hour HH:MM');
const name = z.string().trim().min(1).max(80);
const longText = z.string().max(5000);

// Units and scores ------------------------------------------------------------

export const LoadUnit = z.enum(LOAD_UNITS);
export const DistanceUnit = z.enum(DISTANCE_UNITS);
export const Scoring = z.enum(SCORINGS);

/** Weight in whole grams with the unit it was typed in, which is also the unit to show it in. */
export const Load = z.object({ grams: z.number().int().min(1).max(MAX_GRAMS), unit: LoadUnit });
export const LoadSet = Load.extend({ reps: z.number().int().min(1).max(1000) });

const count = z.number().int().min(0).max(100_000);

export const Score = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('time'),
      /** Milliseconds. Null when the time cap ran out. */
      ms: z.number().int().min(1).max(MAX_MILLISECONDS).nullable(),
      /** Repetitions still to do when the cap ran out, if known. */
      repsLeft: z.number().int().min(1).max(100_000).nullable(),
    })
    .refine((s) => s.ms === null || s.repsLeft === null, { message: 'A finished time has no reps left', path: ['repsLeft'] }),
  /** Full rounds, plus the repetitions of the unfinished one. */
  z.object({ type: z.literal('rounds_reps'), rounds: count, reps: count }),
  z.object({ type: z.literal('load'), sets: z.array(LoadSet).min(1).max(50) }),
  z.object({ type: z.literal('reps'), reps: count }),
  z.object({ type: z.literal('distance'), mm: z.number().int().min(1).max(MAX_MILLIMETRES), unit: DistanceUnit }),
  z.object({ type: z.literal('calories'), calories: count }),
  z.object({ type: z.literal('pass_fail'), passed: z.boolean() }),
]);

// Settings, movements, programs, benchmarks -------------------------------------

export const ScalingLevel = z.object({ id, name: z.string() });
export const Division = z.object({ id, name: z.string() });

export const TrainingSettings = z.object({
  loadUnit: LoadUnit,
  /** Whether members who have not decided for themselves appear on leaderboards. */
  showOnLeaderboards: z.boolean(),
  /** Whether results as prescribed always rank above scaled ones. */
  levelsFirst: z.boolean(),
  /** Hardest first; the first is as prescribed. */
  levels: z.array(ScalingLevel),
  divisions: z.array(Division),
});

const namedList = z
  .array(z.object({ id: id.optional(), name: z.string().trim().min(1).max(40) }))
  .max(20)
  .refine((items) => new Set(items.map((i) => i.name.toLowerCase())).size === items.length, 'Two of these have the same name');

export const UpdateTrainingSettingsBody = z
  .object({
    loadUnit: LoadUnit,
    showOnLeaderboards: z.boolean(),
    levelsFirst: z.boolean(),
    /** The whole list in order. One that is left out is retired: earlier results keep it. */
    levels: namedList.min(1),
    /** The whole list in order. One that is left out is deleted. */
    divisions: namedList,
  })
  .partial();

export const MovementCategory = z.enum(['barbell', 'dumbbell_kettlebell', 'gymnastics', 'cardio', 'accessory']);
export const MovementMeasure = z.enum(['load', 'reps', 'distance', 'time', 'calories']);

export const Movement = z.object({
  id,
  name: z.string(),
  category: MovementCategory,
  /** How it is usually measured; the builder starts a part with the matching scoring. */
  measure: MovementMeasure,
  description: z.string().nullable(),
  active: z.boolean(),
});
export const CreateMovementBody = z.object({ name, category: MovementCategory, measure: MovementMeasure, description: z.string().max(2000).optional() });
export const UpdateMovementBody = z
  .object({ name, category: MovementCategory, measure: MovementMeasure, description: z.string().max(2000).nullable(), active: z.boolean() })
  .partial();

export const Program = z.object({
  id,
  name: z.string(),
  description: z.string().nullable(),
  locationId: id.nullable(),
  /** The time zone the publish time is in: the location's, or that of the gym's first location. */
  timezone: z.string(),
  publishDaysBefore: z.number().int(),
  publishTime: z.string(),
  active: z.boolean(),
});
const programFields = {
  name,
  description: z.string().max(2000).nullable(),
  locationId: id.nullable(),
  publishDaysBefore: z.number().int().min(0).max(14),
  publishTime: localTime,
};
export const CreateProgramBody = z.object(programFields).partial().required({ name: true });
/** A new publish time applies to workouts published from then on. */
export const UpdateProgramBody = z.object({ ...programFields, active: z.boolean() }).partial();
export const ProgramRef = z.object({ id, name: z.string() });

const NamedRef = z.object({ id, name: z.string() });

// Workouts --------------------------------------------------------------------

export const PartKind = z.enum(PART_KINDS);

export const PrescribedSets = z.object({
  sets: z.number().int().min(1).max(50),
  reps: z.number().int().min(1).max(1000),
  /** Percent of the member's one-rep max of the part's movement. */
  percent: z.number().int().min(1).max(150).nullable(),
});

const partFields = {
  kind: PartKind,
  title: z.string().trim().min(1).max(120),
  description: longText.nullable(),
  scoring: Scoring,
  /** Timed parts only. */
  timeCapSeconds: z.number().int().min(1).max(86_400).nullable(),
  /** Rounds-and-reps parts only: how many repetitions make a round, so that a result cannot claim more. */
  repsPerRound: z.number().int().min(1).max(100_000).nullable(),
  prescription: z.array(PrescribedSets).max(20),
};

export const WorkoutPartInput = z.object({
  /** Set to change an existing part; without it the part is new. */
  id: id.optional(),
  ...partFields,
  movementId: id.nullable(),
  benchmarkId: id.nullable(),
  /** The levels to choose from when logging. Empty when the part is not scaled. */
  levels: z.array(z.object({ levelId: id, description: z.string().max(500).nullable() })).max(20),
});

export const WorkoutPart = z.object({
  id,
  ...partFields,
  movement: NamedRef.nullable(),
  benchmark: NamedRef.nullable(),
  levels: z.array(z.object({ levelId: id, name: z.string(), description: z.string().nullable() })),
});

/** What members see of a workout. */
export const PublicWorkout = z.object({
  id,
  program: ProgramRef,
  date: z.string(),
  title: z.string(),
  description: z.string().nullable(),
  parts: z.array(WorkoutPart),
});

export const Workout = PublicWorkout.extend({
  coachNotes: z.string().nullable(),
  status: z.enum(['draft', 'published']),
  /** When members can see it. Null for a draft. */
  publishAt: z.iso.datetime().nullable(),
  /** Whether members can see it now. */
  visible: z.boolean(),
  resultCount: z.number().int(),
  /** Changes with every save. */
  updatedAt: z.iso.datetime(),
});

export const SaveWorkoutBody = z.object({
  programId: id,
  date: isoDate,
  title: z.string().trim().min(1).max(120),
  description: longText.nullable(),
  coachNotes: longText.nullable(),
  parts: z.array(WorkoutPartInput).max(20),
});
/** With the `updatedAt` of the workout that was edited, the save is refused if someone else has changed it since. */
export const UpdateWorkoutBody = SaveWorkoutBody.extend({ updatedAt: z.iso.datetime().optional() });

/** At most 62 days. */
export const ListWorkoutsQuery = z.object({ from: isoDate, to: isoDate, programId: id.optional() });

export const PublishWorkoutsBody = z.object({
  workoutIds: z.array(id).min(1).max(100),
  /** An instant, or `now`. Left out, each becomes visible at its program's publish time. */
  at: z.union([z.literal('now'), z.iso.datetime({ offset: true })]).optional(),
});

export const CopyWorkoutsBody = z.object({
  fromProgramId: id,
  /** The days to copy, both included. */
  from: isoDate,
  to: isoDate,
  toProgramId: id,
  /** Where the first copied day lands. Several dates repeat the days there. */
  toDates: z.array(isoDate).min(1).max(52),
});
export const CopyWorkoutsResult = z.object({
  created: z.array(Workout),
  /** Dates that already had a workout, which was left alone. */
  skippedDates: z.array(z.string()),
});

export const Benchmark = z.object({
  id,
  name: z.string(),
  scoring: Scoring,
  timesUsed: z.number().int(),
  lastDate: z.string().nullable(),
  /** The part as it was last programmed, to start the next one from. */
  latest: WorkoutPart.nullable(),
});
export const CreateBenchmarkBody = z.object({ name, scoring: Scoring.exclude(['none']) });
export const UpdateBenchmarkBody = z.object({ name });

// Results ---------------------------------------------------------------------

export const Result = z.object({
  id,
  partId: id,
  personId: id,
  score: Score,
  level: ScalingLevel.nullable(),
  sessionId: id.nullable(),
  note: z.string().nullable(),
  private: z.boolean(),
  updatedAt: z.iso.datetime(),
});

const resultFields = {
  score: Score,
  /** One of the part's levels. Required when it has any. */
  levelId: id.nullable().optional(),
  /** Left out, the class they booked or checked in to that day is used if there is one. */
  sessionId: id.nullable().optional(),
  note: z.string().max(2000).nullable().optional(),
  private: z.boolean().optional(),
};
export const LogResultBody = z.object({
  /** Made up by the client; repeating it returns the result already logged. */
  requestId: id,
  ...resultFields,
});
export const StaffLogResultBody = LogResultBody.extend({ personId: id });
export const UpdateResultBody = z.object(resultFields).partial();

/** A record a result or lift made. */
export const RecordMade = z.object({
  /** `first`: nothing to compare it with yet. */
  kind: z.enum(['first', 'improved']),
  movementId: id.nullable(),
  benchmarkId: id.nullable(),
  /** The movement's or benchmark's name. */
  name: z.string(),
  /** Movements only: the number of repetitions it is the record for. */
  reps: z.number().int().nullable(),
});
export const LoggedResult = z.object({ result: Result, records: z.array(RecordMade) });

export const PersonResult = Result.extend({ person: z.object({ id, firstName: z.string(), lastName: z.string() }) });

export const LeaderboardQuery = z.object({ levelId: id.optional(), sessionId: id.optional(), divisionId: id.optional() });
export const LeaderboardEntry = z.object({
  resultId: id,
  rank: z.number().int(),
  name: z.string(),
  score: Score,
  level: ScalingLevel.nullable(),
  isMe: z.boolean(),
});
export const Leaderboard = z.object({
  part: z.object({ id, title: z.string(), scoring: Scoring }),
  entries: z.array(LeaderboardEntry),
  /** The member's own result when others cannot see it, and why. */
  hidden: z.object({ score: Score, level: ScalingLevel.nullable(), reason: z.enum(['private', 'opted_out']) }).nullable(),
  /** What this board can be filtered by. */
  filters: z.object({
    levels: z.array(ScalingLevel),
    sessions: z.array(z.object({ id, name: z.string(), startsAt: z.iso.datetime(), timezone: z.string() })),
    divisions: z.array(Division),
  }),
});

// Records ---------------------------------------------------------------------

export const OneRepMax = Load.extend({
  /** The set it is estimated from; null when it was lifted. */
  estimatedFrom: LoadSet.nullable(),
});

export const Lift = LoadSet.extend({
  on: z.string(),
  /** Set for a lift added by hand, which can be deleted. */
  manualLiftId: id.nullable(),
  /** Where it was logged; null for a lift added by hand. */
  workoutTitle: z.string().nullable(),
});
/** The heaviest set of at least `reps` repetitions. */
export const RepMax = z.object({ reps: z.number().int(), lift: Lift });

const MovementRecord = z.object({ movement: NamedRef, oneRepMax: OneRepMax, maxes: z.array(RepMax) });
export const BenchmarkAttempt = z.object({ resultId: id, on: z.string(), score: Score, level: ScalingLevel.nullable(), note: z.string().nullable() });

export const PersonalRecords = z.object({
  movements: z.array(MovementRecord),
  benchmarks: z.array(z.object({ benchmark: NamedRef, best: BenchmarkAttempt, attempts: z.number().int() })),
});
export const MovementHistory = z.object({
  movement: NamedRef,
  oneRepMax: OneRepMax.nullable(),
  maxes: z.array(RepMax),
  /** Every set, newest first. */
  lifts: z.array(Lift),
});
export const BenchmarkHistory = z.object({
  benchmark: NamedRef.extend({ scoring: Scoring }),
  repsPerRound: z.number().int().nullable(),
  best: BenchmarkAttempt.nullable(),
  /** Newest first. */
  attempts: z.array(BenchmarkAttempt),
});

export const AddLiftBody = LoadSet.extend({
  /** Made up by the client; repeating it returns the same lift. */
  requestId: id,
  movementId: id,
  performedOn: isoDate,
});
export const AddedLift = z.object({ id, records: z.array(RecordMade) });

export const PersonResultHistory = z.object({ result: Result, date: z.string(), workoutTitle: z.string(), partTitle: z.string(), programName: z.string() });
export const HistoryQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(30),
  offset: z.coerce.number().int().min(0).default(0),
});

// Member-facing ---------------------------------------------------------------

export const MyWorkoutPart = WorkoutPart.extend({
  /** What the percentages are taken from; null without percentages or without a record. */
  percentOf: OneRepMax.nullable(),
  /** The weight for each line of the prescription, rounded to what a barbell can be loaded to. */
  workingLoads: z.array(Load.nullable()),
  myResult: Result.nullable(),
});
export const MyWorkout = PublicWorkout.extend({ parts: z.array(MyWorkoutPart) });

export const MyTraining = z.object({
  /** Today's date at the gym. */
  today: z.string(),
  loadUnit: LoadUnit,
  showOnLeaderboards: z.boolean(),
  programs: z.array(ProgramRef),
  divisions: z.array(Division.extend({ mine: z.boolean() })),
});
export const UpdateMyTrainingBody = z
  .object({ loadUnit: LoadUnit, showOnLeaderboards: z.boolean(), /** The divisions to be listed under. */ divisionIds: z.array(id).max(20) })
  .partial();
