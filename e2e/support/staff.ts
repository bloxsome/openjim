import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { qrSquares } from '@openjim/checkin-code/qr';
import { ok, type Actor, type Gym } from './gym.ts';
import { wallClock } from './time.ts';

export const addCoachedClass = (gym: Gym, locationId: string, name: string, startsAt: Date, coachUserId: string) =>
  ok(
    gym.owner.api.POST('/v1/orgs/{orgId}/class-sessions', {
      params: { path: { orgId: gym.id } },
      body: { locationId, name, startsAt: startsAt.toISOString(), durationMinutes: 60, capacity: 8, coachUserId },
    }),
  );

export const askForCover = (gym: Gym, coach: Actor, sessionId: string, note: string) =>
  ok(coach.api.POST('/v1/orgs/{orgId}/class-sessions/{sessionId}/cover', { params: { path: { orgId: gym.id, sessionId } }, body: { requestId: randomUUID(), note } }));

/** A class today whose program has a published workout with a scaled timed part and a lift. Returns the class. */
export async function addClassWithWorkout(gym: Gym, locationId: string, name: string, startsAt: Date, coachUserId: string) {
  const path = { orgId: gym.id };
  const { api } = gym.owner;
  const [program] = await ok(api.GET('/v1/orgs/{orgId}/programs', { params: { path } }));
  const { levels } = await ok(api.GET('/v1/orgs/{orgId}/training-settings', { params: { path } }));
  const movement = (await ok(api.GET('/v1/orgs/{orgId}/movements', { params: { path } }))).find((m) => m.name === 'Back squat')!;
  const { date, time } = wallClock(startsAt);
  await ok(
    api.POST('/v1/orgs/{orgId}/class-series', {
      params: { path },
      body: { locationId, name, weekdays: [0, 1, 2, 3, 4, 5, 6], startTime: time, durationMinutes: 60, capacity: 8, startsOn: date, coachUserId, programId: program!.id },
    }),
  );
  const part = { description: null, timeCapSeconds: null, repsPerRound: null, prescription: [], movementId: null, benchmarkId: null, levels: [] };
  const workout = await ok(
    api.POST('/v1/orgs/{orgId}/workouts', {
      params: { path },
      body: {
        programId: program!.id,
        date,
        title: 'Heavy Thursday',
        description: null,
        coachNotes: 'Watch the depth.',
        parts: [
          { ...part, kind: 'strength', title: 'Back squat', scoring: 'load', movementId: movement.id, prescription: [{ sets: 1, reps: 5, percent: null }] },
          { ...part, kind: 'conditioning', title: 'Finisher', scoring: 'time', levels: levels.map((l) => ({ levelId: l.id, description: null })) },
        ],
      },
    }),
  );
  await ok(api.POST('/v1/orgs/{orgId}/workouts/publish', { params: { path }, body: { workoutIds: [workout.id], at: 'now' } }));
  const from = new Date(startsAt.getTime() - 3_600_000).toISOString();
  const sessions = await ok(api.GET('/v1/orgs/{orgId}/class-sessions', { params: { path, query: { from, to: new Date(startsAt.getTime() + 3_600_000).toISOString() } } }));
  return sessions.find((s) => s.name === name)!;
}

/** Holds a QR code up to the camera of every page opened from here on. Everything behind the camera is real. */
export async function holdUpToCamera(page: Page, text: string): Promise<void> {
  await page.addInitScript((squares) => {
    const [scale, margin] = [8, 60];
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = squares.length * scale + margin * 2;
    const context = canvas.getContext('2d')!;
    const draw = () => {
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.fillStyle = '#000';
      squares.forEach((row, y) => row.forEach((dark, x) => dark && context.fillRect(margin + x * scale, margin + y * scale, scale, scale)));
    };
    draw();
    // A canvas yields a new frame only when it is drawn on.
    setInterval(draw, 50);
    navigator.mediaDevices.getUserMedia = () => Promise.resolve(canvas.captureStream(20));
  }, qrSquares(text) as boolean[][]);
}
