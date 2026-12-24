import type { Score, Scoring } from './scoring.js';
import { distanceNumber, loadNumber, MAX_GRAMS, parseDecimal, parseDistance, parseLoad, parseTime, timeParts, type DistanceUnit, type LoadUnit } from './units.js';

/** A result as it is being typed: the text of each box, whichever of them the scoring uses. */
export interface ScoreDraft {
  capped: boolean;
  minutes: string;
  seconds: string;
  repsLeft: string;
  rounds: string;
  /** Repetitions, or the extra ones after full rounds. */
  reps: string;
  calories: string;
  distance: string;
  distanceUnit: DistanceUnit;
  sets: Array<{ reps: string; load: string }>;
  loadUnit: LoadUnit;
  passed: boolean;
}

interface DraftFor {
  scoring: Scoring;
  prescription: Array<{ reps: number }>;
}

/** An empty form, or a stored result opened for editing. */
export function startDraft(part: DraftFor, loadUnit: LoadUnit, score?: Score): ScoreDraft {
  const draft: ScoreDraft = {
    capped: false,
    minutes: '',
    seconds: '',
    repsLeft: '',
    rounds: '',
    reps: '',
    calories: '',
    distance: '',
    distanceUnit: loadUnit === 'lb' ? 'mi' : 'm',
    // One row per prescribed line, so that most people only type the weight.
    sets: part.prescription.length ? part.prescription.map((p) => ({ reps: String(p.reps), load: '' })) : [{ reps: '1', load: '' }],
    loadUnit,
    passed: true,
  };
  switch (score?.type) {
    case undefined:
      return draft;
    case 'time': {
      if (score.ms === null) return { ...draft, capped: true, repsLeft: score.repsLeft === null ? '' : String(score.repsLeft) };
      const { minutes, seconds } = timeParts(score.ms);
      return { ...draft, minutes: String(minutes), seconds };
    }
    case 'rounds_reps':
      return { ...draft, rounds: String(score.rounds), reps: String(score.reps) };
    case 'load': {
      // Sets typed in different units are shown in that of the first.
      const { unit } = score.sets[0]!;
      return { ...draft, loadUnit: unit, sets: score.sets.map((s) => ({ reps: String(s.reps), load: loadNumber(s.grams, unit) })) };
    }
    case 'reps':
      return { ...draft, reps: String(score.reps) };
    case 'distance':
      return { ...draft, distance: distanceNumber(score.mm, score.unit), distanceUnit: score.unit };
    case 'calories':
      return { ...draft, calories: String(score.calories) };
    case 'pass_fail':
      return { ...draft, passed: score.passed };
  }
}

/** The typed result, or what to tell the person who typed it. */
export function readDraft(scoring: Scoring, draft: ScoreDraft): { score: Score; error?: undefined } | { score?: undefined; error: string } {
  const whole = (text: string) => parseDecimal(text, 0);
  switch (scoring) {
    case 'time': {
      if (draft.capped) {
        if (draft.repsLeft.trim() === '') return { score: { type: 'time', ms: null, repsLeft: null } };
        const repsLeft = whole(draft.repsLeft);
        return repsLeft ? { score: { type: 'time', ms: null, repsLeft } } : { error: 'Enter the reps left as a whole number, or leave it empty.' };
      }
      const ms = parseTime(draft.minutes, draft.seconds);
      return ms === null ? { error: 'Enter your time in minutes and seconds, with seconds under 60.' } : { score: { type: 'time', ms, repsLeft: null } };
    }
    case 'rounds_reps': {
      const rounds = draft.rounds.trim() === '' ? 0 : whole(draft.rounds);
      const reps = draft.reps.trim() === '' ? 0 : whole(draft.reps);
      if (rounds === null || reps === null || draft.rounds.trim() + draft.reps.trim() === '') return { error: 'Enter your full rounds and any extra reps.' };
      return { score: { type: 'rounds_reps', rounds, reps } };
    }
    case 'load': {
      const sets = [];
      // Prescribed lines left empty were not done, or not worth noting.
      for (const row of draft.sets.filter((s) => s.load.trim() !== '')) {
        const reps = whole(row.reps);
        const grams = parseLoad(row.load, draft.loadUnit);
        if (grams === null) return { error: `“${row.load.trim()}” is not a weight. Use at most ${loadNumber(MAX_GRAMS, draft.loadUnit)} ${draft.loadUnit}.` };
        if (!reps) return { error: 'Enter how many reps you did at each weight.' };
        sets.push({ reps, grams, unit: draft.loadUnit });
      }
      return sets.length ? { score: { type: 'load', sets } } : { error: 'Enter the weight of at least one set.' };
    }
    case 'reps': {
      const reps = whole(draft.reps);
      return reps === null ? { error: 'Enter your reps as a whole number.' } : { score: { type: 'reps', reps } };
    }
    case 'distance': {
      const mm = parseDistance(draft.distance, draft.distanceUnit);
      return mm === null ? { error: 'Enter your distance as a number.' } : { score: { type: 'distance', mm, unit: draft.distanceUnit } };
    }
    case 'calories': {
      const calories = whole(draft.calories);
      return calories === null ? { error: 'Enter your calories as a whole number.' } : { score: { type: 'calories', calories } };
    }
    case 'pass_fail':
      return { score: { type: 'pass_fail', passed: draft.passed } };
    case 'none':
      return { error: 'This part has no score.' };
  }
}
