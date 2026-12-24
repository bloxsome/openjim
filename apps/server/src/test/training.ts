import { randomUUID } from 'node:crypto';
import type { api } from '@openjim/contracts';
import { expect } from 'vitest';
import type { z } from 'zod';
import { addDays, localDate } from '../lib/time.js';
import { registerOwner, type Actor, type Harness } from './harness.js';

export type Workout = z.infer<typeof api.Workout>;
type PartInput = z.input<typeof api.WorkoutPartInput>;
export type Score = z.infer<typeof api.Score>;

/** Call the API; the path starts after /v1. */
export const caller =
  (h: Harness) =>
  async (actor: Actor, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, payload?: object) => {
    const res = await h.app.inject({ method, url: `/v1${path}`, headers: actor.headers, ...(payload ? { payload } : {}) });
    return { status: res.statusCode, body: res.body ? res.json() : null };
  };

export const kg = (kilos: number) => ({ grams: kilos * 1000, unit: 'kg' as const });
export const time = (ms: number | null, repsLeft: number | null = null): Score => ({ type: 'time', ms, repsLeft });
export const lifted = (...sets: Array<[reps: number, kilos: number]>): Score => ({ type: 'load', sets: sets.map(([reps, k]) => ({ reps, ...kg(k) })) });

/** A gym in New York with everything a workout refers to. */
export async function trainingGym(h: Harness) {
  const owner = await registerOwner(h);
  const call = caller(h);
  const at = `/orgs/${owner.orgId}`;
  const location = (await call(owner, 'POST', `${at}/locations`, { name: 'Main', timezone: 'America/New_York' })).body as { id: string };
  const today = localDate(new Date(), 'America/New_York');
  const [program] = (await call(owner, 'GET', `${at}/programs`)).body as Array<{ id: string }>;
  const settings = (await call(owner, 'GET', `${at}/training-settings`)).body as { levels: Array<{ id: string; name: string }> };
  const movements = (await call(owner, 'GET', `${at}/movements`)).body as Array<{ id: string; name: string }>;
  const [rx, scaled] = [settings.levels[0]!, settings.levels[1]!];

  const part = (fields: Partial<PartInput> = {}): PartInput => ({
    kind: 'conditioning',
    title: 'Metcon',
    description: null,
    scoring: 'time',
    timeCapSeconds: null,
    repsPerRound: null,
    prescription: [],
    movementId: null,
    benchmarkId: null,
    levels: [],
    ...fields,
  });
  const body = (parts: PartInput[], fields: object = {}) => ({ programId: program!.id, date: today, title: 'Tuesday', description: null, coachNotes: null, parts, ...fields });
  const create = async (parts: PartInput[], fields: object = {}): Promise<Workout> => {
    const res = await call(owner, 'POST', `${at}/workouts`, body(parts, fields));
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body;
  };
  return {
    owner,
    at,
    my: `/my/orgs/${owner.orgId}`,
    locationId: location.id,
    today,
    day: (offset: number) => addDays(today, offset),
    programId: program!.id,
    rx: rx.id,
    scaled: scaled.id,
    bothLevels: [
      { levelId: rx.id, description: '43 kg' },
      { levelId: scaled.id, description: null },
    ],
    movement: (name: string) => movements.find((m) => m.name === name)!.id,
    part,
    body,
    create,
    /** Create a workout that members can see now. */
    async published(parts: PartInput[], fields: object = {}): Promise<Workout> {
      const workout = await create(parts, fields);
      const res = await call(owner, 'POST', `${at}/workouts/publish`, { workoutIds: [workout.id], at: 'now' });
      expect(res.status).toBe(200);
      return res.body[0];
    },
    async benchmark(name: string, scoring: string): Promise<string> {
      const res = await call(owner, 'POST', `${at}/benchmarks`, { name, scoring });
      expect(res.status).toBe(201);
      return res.body.id;
    },
    log: (actor: Actor, partId: string, score: Score, extra: object = {}) =>
      call(actor, 'POST', `/my/orgs/${owner.orgId}/workout-parts/${partId}/results`, { requestId: randomUUID(), score, ...extra }),
  };
}

export type TrainingGym = Awaited<ReturnType<typeof trainingGym>>;

export async function eventsOf(h: Harness, orgId: string, type: string): Promise<Array<Record<string, unknown>>> {
  const { rows } = await h.db.pool.query('select payload from outbox_events where org_id = $1 and type = $2 order by occurred_at, id', [orgId, type]);
  return rows.map((r) => r.payload);
}
