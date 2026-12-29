import type { paths } from '@openjim/api-client';

type Json<R> = R extends { content: { 'application/json': infer T } } ? T : never;
type Responses<P extends keyof paths, M extends keyof paths[P]> = paths[P][M] extends { responses: infer R } ? R : never;
/** The JSON body of a successful (200 or 201) response, taken from the generated API types. */
export type Ok<P extends keyof paths, M extends keyof paths[P]> =
  Responses<P, M> extends infer R ? Json<R[Extract<keyof R, 200 | 201>]> : never;

type MeResponse = Ok<'/v1/me', 'get'>;
/** `emailVerified` is missing when only the sign-in answer is known, which does not carry it. */
export type Me = Omit<MeResponse, 'emailVerified'> & Partial<Pick<MeResponse, 'emailVerified'>>;
export type SessionResponse = Ok<'/v1/auth/login', 'post'>;
export type AccountDeletion = Ok<'/v1/me/deletion', 'get'>;
export type Gym = Me['memberOf'][number];
export type MyFamily = Ok<'/v1/my/orgs/{orgId}/family', 'get'>;
/** Someone the signed-in guardian acts for. */
export type Child = MyFamily['children'][number];
export type PublicOrg = Ok<'/v1/public/orgs/{slug}', 'get'>;
export type MessagePreferences = Ok<'/v1/my/orgs/{orgId}/message-preferences', 'get'>;
export type MyMessage = Ok<'/v1/my/orgs/{orgId}/conversation', 'get'>['messages'][number];
type MemberPush = Ok<'/v1/my/orgs/{orgId}/push-preferences', 'get'>;
type StaffPush = Ok<'/v1/orgs/{orgId}/push-preferences', 'get'>;
/** Of either side of the app: whichever kinds it has. */
export type PushPreferences = Partial<MemberPush & StaffPush>;
export type MyDocument = Ok<'/v1/my/orgs/{orgId}/documents', 'get'>[number];
export type Plan = Ok<'/v1/my/orgs/{orgId}/plans', 'get'>[number];
export type Subscription = Ok<'/v1/my/orgs/{orgId}/subscriptions', 'get'>[number];
export type BillingSettings = Ok<'/v1/my/orgs/{orgId}/billing-settings', 'get'>;
export type PaymentMethod = Ok<'/v1/my/orgs/{orgId}/payment-methods', 'get'>[number];
export type PaymentOptions = Ok<'/v1/my/orgs/{orgId}/payment-options', 'get'>;
export type ClassSession = Ok<'/v1/my/orgs/{orgId}/class-sessions', 'get'>[number];
export type MyReservation = Ok<'/v1/my/orgs/{orgId}/reservations', 'get'>[number];
export type Reservation = Ok<'/v1/my/orgs/{orgId}/reservations', 'post'>;
export type AppointmentType = Ok<'/v1/my/orgs/{orgId}/appointment-types', 'get'>[number];
export type AppointmentSlot = Ok<'/v1/my/orgs/{orgId}/appointment-types/{typeId}/slots', 'get'>[number];
export type MyAppointment = Ok<'/v1/my/orgs/{orgId}/appointments', 'get'>[number];
export type MyCheckinSettings = Ok<'/v1/my/orgs/{orgId}/checkin-settings', 'get'>;
export type MyTraining = Ok<'/v1/my/orgs/{orgId}/training', 'get'>;
export type MyWorkout = Ok<'/v1/my/orgs/{orgId}/workouts', 'get'>[number];
export type MyWorkoutPart = MyWorkout['parts'][number];
export type RecordMade = Ok<'/v1/my/orgs/{orgId}/results/{resultId}', 'patch'>['records'][number];
export type Leaderboard = Ok<'/v1/my/orgs/{orgId}/workout-parts/{partId}/leaderboard', 'get'>;

/** A gym this account helps run, with what it may do there. */
export type StaffGym = Me['memberships'][number];
export type Location = Ok<'/v1/orgs/{orgId}/locations', 'get'>[number];
export type Person = Ok<'/v1/orgs/{orgId}/people/{personId}', 'get'>;
export type StaffClass = Ok<'/v1/orgs/{orgId}/class-sessions/{sessionId}', 'get'>;
export type CoachClass = Ok<'/v1/orgs/{orgId}/coaching/classes', 'get'>[number];
export type RosterEntry = Ok<'/v1/orgs/{orgId}/class-sessions/{sessionId}/roster', 'get'>[number];
export type StaffCheckin = Ok<'/v1/orgs/{orgId}/checkins', 'post'>;
export type CoverRequest = Ok<'/v1/orgs/{orgId}/cover-requests', 'get'>[number];
export type StaffWorkout = NonNullable<Ok<'/v1/orgs/{orgId}/class-sessions/{sessionId}/workout', 'get'>['workout']>;
export type WorkoutPart = StaffWorkout['parts'][number];

/** A failed API call: the server's error code and human message, or `network` when it could not be reached. */
export class ApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

interface FetchResult<T> {
  data?: T;
  error?: unknown;
  response: Response;
}

/** Awaits a typed client call and returns its body, or throws an ApiError carrying the server's code and message. */
export const unwrap = async <T>(call: Promise<FetchResult<T>>): Promise<T> => (await answered(call)).data;

/** The same with the status, for the calls where 200 and 201 mean different things. */
export async function answered<T>(call: Promise<FetchResult<T>>): Promise<{ data: T; status: number }> {
  let result: FetchResult<T>;
  try {
    result = await call;
  } catch {
    throw new ApiError('network', 'Could not reach the server. Check your connection and try again.', 0);
  }
  if (result.response.ok) return { data: result.data as T, status: result.response.status };
  const error = has(result.error, 'error') ? result.error.error : undefined;
  const code = has(error, 'code') && typeof error.code === 'string' ? error.code : 'http_error';
  const message =
    has(error, 'message') && typeof error.message === 'string' ? error.message : `The server answered with an error (${result.response.status}).`;
  throw new ApiError(code, message, result.response.status);
}

const has = <K extends string>(value: unknown, key: K): value is Record<K, unknown> => typeof value === 'object' && value !== null && key in value;

export function toApiError(err: unknown): ApiError {
  if (err instanceof ApiError) return err;
  return new ApiError('unknown', err instanceof Error ? err.message : 'Something went wrong', 0);
}
