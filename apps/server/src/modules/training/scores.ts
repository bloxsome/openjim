import type { LoadSet, Score } from '@openjim/training';
import type { results } from '../../db/schema.js';

type ResultRow = typeof results.$inferSelect;
type ScoreColumns = Pick<ResultRow, 'scoring' | 'timeMs' | 'repsLeft' | 'rounds' | 'reps' | 'distanceMm' | 'distanceUnit' | 'calories' | 'passed'>;

/** A score as columns of `results`. The sets of a load go to result_sets. */
export function scoreColumns(score: Score): ScoreColumns {
  const columns: ScoreColumns = {
    scoring: score.type,
    timeMs: null,
    repsLeft: null,
    rounds: null,
    reps: null,
    distanceMm: null,
    distanceUnit: null,
    calories: null,
    passed: null,
  };
  switch (score.type) {
    case 'time':
      return { ...columns, timeMs: score.ms, repsLeft: score.repsLeft };
    case 'rounds_reps':
      return { ...columns, rounds: score.rounds, reps: score.reps };
    case 'load':
      return columns;
    case 'reps':
      return { ...columns, reps: score.reps };
    case 'distance':
      return { ...columns, distanceMm: score.mm, distanceUnit: score.unit };
    case 'calories':
      return { ...columns, calories: score.calories };
    case 'pass_fail':
      return { ...columns, passed: score.passed };
  }
}

/** The database's checks guarantee the columns each scoring needs. */
export function toScore(row: ScoreColumns, sets: LoadSet[] = []): Score {
  switch (row.scoring) {
    case 'time':
      return { type: 'time', ms: row.timeMs, repsLeft: row.repsLeft };
    case 'rounds_reps':
      return { type: 'rounds_reps', rounds: row.rounds!, reps: row.reps! };
    case 'load':
      return { type: 'load', sets };
    case 'reps':
      return { type: 'reps', reps: row.reps! };
    case 'distance':
      return { type: 'distance', mm: row.distanceMm!, unit: row.distanceUnit! };
    case 'calories':
      return { type: 'calories', calories: row.calories! };
    case 'pass_fail':
      return { type: 'pass_fail', passed: row.passed! };
    case 'none':
      throw new Error('A part without a score has no results');
  }
}
