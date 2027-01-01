import { createApiClient, type paths } from '@openjim/api-client';

const asking = new Map<string, Promise<Response>>();

/**
 * Parts of a page that ask the same thing at the same moment share one request: the cards of Settings each read the staff or
 * the roles for themselves. Only within the moment, so that whoever asks after a change never gets an answer from before it.
 */
const fetchShared: typeof fetch = (input, init) => {
  if (!(input instanceof Request) || input.method !== 'GET') return fetch(input, init).finally(() => asking.clear());
  const question = `${input.url} ${input.headers.get('x-person-id')}`;
  let answer = asking.get(question);
  if (!answer) {
    answer = fetch(input, init);
    asking.set(question, answer);
    setTimeout(() => asking.delete(question));
  }
  return answer.then((response) => response.clone());
};

/** Same-origin client: requests go to /v1 on this app and are proxied to the API (see next.config.ts). */
export const api = createApiClient({ fetch: fetchShared, actingFor: (orgId) => (acting?.orgId === orgId ? acting.personId : undefined) });

/** The child whom the member pages are about, when a guardian has switched to one. */
let acting: { orgId: string; personId: string } | undefined;
export const actFor = (child?: typeof acting) => {
  acting = child;
};

/** The JSON body of a successful response, taken from the generated OpenAPI types. */
type Ok<P extends keyof paths, M extends keyof paths[P], S extends number = 200> = paths[P][M] extends {
  responses: Record<S, { content: { 'application/json': infer T } }>;
}
  ? T
  : never;

/** The JSON request body of an operation. */
export type Body<P extends keyof paths, M extends keyof paths[P]> = paths[P][M] extends {
  requestBody?: { content: { 'application/json': infer T } };
}
  ? T
  : never;

export type Me = Ok<'/v1/me', 'get'>;
export type Membership = Me['memberships'][number];
export type Org = Membership['org'];
export type MemberOf = Me['memberOf'][number];
export type PublicOrg = Ok<'/v1/public/orgs/{slug}', 'get'>;
export type Location = Ok<'/v1/orgs/{orgId}/locations', 'get'>[number];
export type Role = Ok<'/v1/orgs/{orgId}/roles', 'get'>[number];
export type OrgMember = Ok<'/v1/orgs/{orgId}/members', 'get'>[number];
export type PermissionInfo = Ok<'/v1/permissions', 'get'>[number];
export type ProviderInfo = Ok<'/v1/orgs/{orgId}/payment-providers', 'get'>[number];
export type Person = Ok<'/v1/orgs/{orgId}/people/{personId}', 'get'>;
export type PersonInvite = Ok<'/v1/orgs/{orgId}/people/{personId}/invite', 'post', 201>;
export type Family = NonNullable<Ok<'/v1/orgs/{orgId}/people/{personId}/family', 'get'>>;
export type FamilyPerson = Family['people'][number];
export type MyFamily = Ok<'/v1/my/orgs/{orgId}/family', 'get'>;
export type Plan = Ok<'/v1/orgs/{orgId}/plans', 'get'>[number];
export type TaxRate = Ok<'/v1/orgs/{orgId}/tax-rates', 'get'>[number];
export type Subscription = Ok<'/v1/orgs/{orgId}/people/{personId}/subscriptions', 'get'>[number];
export type Hold = NonNullable<Subscription['hold']>;
export type HoldEntry = Ok<'/v1/orgs/{orgId}/holds', 'get'>[number];
export type HoldPreview = Ok<'/v1/orgs/{orgId}/subscriptions/{subscriptionId}/hold-preview', 'get'>;
export type PlanSwitchPreview = Ok<'/v1/orgs/{orgId}/subscriptions/{subscriptionId}/plan-switch-preview', 'get'>;
export type MemberPlanSwitchPreview = Ok<'/v1/my/orgs/{orgId}/subscriptions/{subscriptionId}/plan-switch-preview', 'get'>;
export type FirstCharge = Ok<'/v1/orgs/{orgId}/plans/{planId}/first-charge', 'get'>;
export type BillingSettings = Ok<'/v1/orgs/{orgId}/billing-settings', 'get'>;
export type Invoice = Ok<'/v1/orgs/{orgId}/invoices', 'get'>[number];
export type InvoiceDetail = Ok<'/v1/orgs/{orgId}/invoices/{invoiceId}', 'get'>;
export type Payment = InvoiceDetail['payments'][number];
export type PaymentMethod = Ok<'/v1/orgs/{orgId}/people/{personId}/payment-methods', 'get'>[number];
export type ClassType = Ok<'/v1/orgs/{orgId}/class-types', 'get'>[number];
export type ClassSeries = Ok<'/v1/orgs/{orgId}/class-series', 'get'>[number];
export type ClassSession = Ok<'/v1/orgs/{orgId}/class-sessions/{sessionId}', 'get'>;
export type RosterEntry = Ok<'/v1/orgs/{orgId}/class-sessions/{sessionId}/roster', 'get'>[number];
export type ClassCoach = ClassSession['coaches'][number];
export type Coach = Ok<'/v1/orgs/{orgId}/coaches', 'get'>[number];
export type CoachHours = Ok<'/v1/orgs/{orgId}/coaches/{userId}/hours', 'get'>;
export type CoachPrivate = Ok<'/v1/orgs/{orgId}/coaches/{userId}/private', 'get'>;
export type CoachCandidate = Ok<'/v1/orgs/{orgId}/class-sessions/{sessionId}/coach-candidates', 'get'>[number];
export type TimeOff = Ok<'/v1/orgs/{orgId}/time-off', 'get'>[number];
export type CoverRequest = Ok<'/v1/orgs/{orgId}/cover-requests', 'get'>[number];
export type MyCoachingClass = Ok<'/v1/orgs/{orgId}/coaching/classes', 'get'>[number];
export type MyCoachingClassDetail = Ok<'/v1/orgs/{orgId}/coaching/classes/{sessionId}', 'get'>;
export type CalendarFeed = Ok<'/v1/orgs/{orgId}/coaching/calendar-feed', 'get'>;
export type PayPeriod = Ok<'/v1/orgs/{orgId}/pay-periods', 'get'>[number];
export type PayReport = Ok<'/v1/orgs/{orgId}/pay-periods/{periodId}', 'get'>;
export type PublicCoach = Ok<'/v1/my/orgs/{orgId}/coaches', 'get'>[number];
export type AppointmentType = Ok<'/v1/orgs/{orgId}/appointment-types', 'get'>[number];
export type AppointmentSlot = Ok<'/v1/orgs/{orgId}/appointment-types/{typeId}/slots', 'get'>[number];
export type Appointment = Ok<'/v1/orgs/{orgId}/appointments', 'get'>[number];
export type AppointmentClient = Appointment['clients'][number];
export type SeriesDate = Ok<'/v1/orgs/{orgId}/appointment-series/preview', 'post'>[number];
export type PersonAppointment = Ok<'/v1/orgs/{orgId}/people/{personId}/appointments', 'get'>[number];
export type ClientNote = Ok<'/v1/orgs/{orgId}/people/{personId}/client-notes', 'get'>[number];
export type MyAppointmentType = Ok<'/v1/my/orgs/{orgId}/appointment-types', 'get'>[number];
export type MyAppointment = Ok<'/v1/my/orgs/{orgId}/appointments', 'get'>[number];
export type PublicAppointmentType = Ok<'/v1/public/orgs/{slug}/appointment-types', 'get'>['types'][number];
export type GuestAppointment = Ok<'/v1/public/appointments/{token}', 'get'>;
export type Checkin = Ok<'/v1/orgs/{orgId}/people/{personId}/checkins', 'get'>[number];
export type CheckinSettings = Ok<'/v1/orgs/{orgId}/checkin-settings', 'get'>;
export type CheckinOption = Ok<'/v1/orgs/{orgId}/people/{personId}/checkin-options', 'get'>[number];
export type CheckinCredential = Ok<'/v1/orgs/{orgId}/people/{personId}/checkin-credentials', 'get'>[number];
export type CreatedCheckinCredential = Ok<'/v1/orgs/{orgId}/people/{personId}/checkin-credentials', 'post', 201>;
export type CheckinCodeCredential = Ok<'/v1/my/orgs/{orgId}/checkin-code', 'post'>;
export type MyCheckinSettings = Ok<'/v1/my/orgs/{orgId}/checkin-settings', 'get'>;
export type GymCode = Ok<'/v1/orgs/{orgId}/locations/{locationId}/gym-code', 'get'>;
export type Kiosk = Ok<'/v1/orgs/{orgId}/kiosks', 'get'>[number];
export type KioskWithCode = Ok<'/v1/orgs/{orgId}/kiosks', 'post', 201>;
export type KioskStatus = Ok<'/v1/kiosk', 'get'>;
export type KioskVisit = Ok<'/v1/kiosk/scan', 'post'>;
export type KioskCheckin = Ok<'/v1/kiosk/checkins', 'post'>;
export type Report = Ok<'/v1/orgs/{orgId}/reports/{report}', 'get'>;
export type ReportOverview = Ok<'/v1/orgs/{orgId}/reports/overview', 'get'>;
export type Document = Ok<'/v1/orgs/{orgId}/documents', 'get'>[number];
export type Signature = Ok<'/v1/orgs/{orgId}/documents/{documentId}/signatures', 'get'>[number];
export type AccountDeletion = Ok<'/v1/me/deletion', 'get'>;
export type MyProfile = Ok<'/v1/my/orgs/{orgId}/profile', 'get'>;
export type MyDocument = Ok<'/v1/my/orgs/{orgId}/documents', 'get'>[number];
export type MyClassSession = Ok<'/v1/my/orgs/{orgId}/class-sessions', 'get'>[number];
export type MyReservation = Ok<'/v1/my/orgs/{orgId}/reservations', 'get'>[number];
export type Message = Ok<'/v1/orgs/{orgId}/messages', 'get'>[number];
export type MessageDetail = Ok<'/v1/orgs/{orgId}/messages/{messageId}', 'get'>;
export type MessageTemplate = Ok<'/v1/orgs/{orgId}/message-templates', 'get'>[number];
export type MessagePreview = Ok<'/v1/orgs/{orgId}/messaging/preview', 'post'>;
export type MessagingSettings = Ok<'/v1/orgs/{orgId}/messaging', 'get'>;
export type MessagingProviderInfo = Ok<'/v1/orgs/{orgId}/messaging/providers', 'get'>[number];
export type PersonMessaging = Ok<'/v1/orgs/{orgId}/people/{personId}/messaging', 'get'>;
export type MessagePreferences = Ok<'/v1/my/orgs/{orgId}/message-preferences', 'get'>;
export type PushPreferences = Ok<'/v1/my/orgs/{orgId}/push-preferences', 'get'>;
export type StaffPushPreferences = Ok<'/v1/orgs/{orgId}/push-preferences', 'get'>;
export type StaffInvite = Ok<'/v1/orgs/{orgId}/invites', 'get'>[number];
export type StaffInviteIssued = Ok<'/v1/orgs/{orgId}/invites', 'post', 201>;
export type StaffInviteLookup = Ok<'/v1/public/invites/lookup', 'post'>;
export type Broadcast = Ok<'/v1/orgs/{orgId}/broadcasts', 'get'>[number];
export type AudienceFilter = Broadcast['filter'];
export type Audience = Ok<'/v1/orgs/{orgId}/broadcasts/audience', 'post'>;
export type Automation = Ok<'/v1/orgs/{orgId}/automations', 'get'>[number];
export type AutomationPreset = Ok<'/v1/orgs/{orgId}/automation-presets', 'get'>[number];
export type AutomationDryRun = Ok<'/v1/orgs/{orgId}/automations/dry-run', 'post'>;
export type AutomationRun = Ok<'/v1/orgs/{orgId}/automations/{automationId}/runs', 'get'>[number];
export type UnsubscribeInfo = Ok<'/v1/public/unsubscribe/{messageId}', 'get'>;
export type TrainingSettings = Ok<'/v1/orgs/{orgId}/training-settings', 'get'>;
export type Movement = Ok<'/v1/orgs/{orgId}/movements', 'get'>[number];
export type Program = Ok<'/v1/orgs/{orgId}/programs', 'get'>[number];
export type Benchmark = Ok<'/v1/orgs/{orgId}/benchmarks', 'get'>[number];
export type Workout = Ok<'/v1/orgs/{orgId}/workouts/{workoutId}', 'get'>;
export type WorkoutPart = Workout['parts'][number];
export type PersonResult = Ok<'/v1/orgs/{orgId}/workouts/{workoutId}/results', 'get'>[number];
export type LoggedResult = Ok<'/v1/my/orgs/{orgId}/results/{resultId}', 'patch'>;
export type Result = LoggedResult['result'];
export type Leaderboard = Ok<'/v1/my/orgs/{orgId}/workout-parts/{partId}/leaderboard', 'get'>;
export type WorkoutDisplay = Ok<'/v1/orgs/{orgId}/workout-display', 'get'>;
export type MyTraining = Ok<'/v1/my/orgs/{orgId}/training', 'get'>;
export type MyWorkout = Ok<'/v1/my/orgs/{orgId}/workouts', 'get'>[number];
export type PersonalRecords = Ok<'/v1/my/orgs/{orgId}/records', 'get'>;
export type MovementHistory = Ok<'/v1/my/orgs/{orgId}/records/movements/{movementId}', 'get'>;
export type BenchmarkHistory = Ok<'/v1/my/orgs/{orgId}/records/benchmarks/{benchmarkId}', 'get'>;
export type Lead = Ok<'/v1/orgs/{orgId}/leads', 'get'>[number];
export type LeadSummary = Ok<'/v1/orgs/{orgId}/leads/summary', 'get'>;
export type LeadSettings = Ok<'/v1/orgs/{orgId}/lead-settings', 'get'>;
export type TimelineEntry = Ok<'/v1/orgs/{orgId}/people/{personId}/timeline', 'get'>[number];
export type Trial = Ok<'/v1/public/trial/lookup', 'post'>;
export type TrialLinkIssued = Ok<'/v1/orgs/{orgId}/people/{personId}/trial-link', 'post', 201>;
export type EnquiryForm = Ok<'/v1/public/orgs/{slug}/enquiry-form', 'get'>;
export type ResultHistory = Ok<'/v1/my/orgs/{orgId}/results', 'get'>[number];
export type ProductCategory = Ok<'/v1/orgs/{orgId}/product-categories', 'get'>[number];
export type Product = Ok<'/v1/orgs/{orgId}/products', 'get'>[number];
export type ProductVariant = Product['variants'][number];
export type StockMovement = Ok<'/v1/orgs/{orgId}/stock-movements', 'get'>[number];
export type Stocktake = Ok<'/v1/orgs/{orgId}/stocktakes', 'get'>[number];
export type StocktakeDetail = Ok<'/v1/orgs/{orgId}/stocktakes/{stocktakeId}', 'get'>;
export type CommerceStatus = Ok<'/v1/orgs/{orgId}/commerce', 'get'>;
export type CommerceConnection = NonNullable<CommerceStatus['connection']>;
export type OutsideLocation = Ok<'/v1/orgs/{orgId}/commerce/{provider}/locations', 'get'>[number];
export type CommercePreview = Ok<'/v1/orgs/{orgId}/commerce/preview', 'post'>;
export type CommerceLogEntry = Ok<'/v1/orgs/{orgId}/commerce/log', 'get'>[number];
export type CommerceLink = Ok<'/v1/orgs/{orgId}/commerce/links', 'get'>[number];
export type Till = Ok<'/v1/orgs/{orgId}/till', 'get'>;
export type TillItem = Till['items'][number];
export type TillCustomer = Ok<'/v1/orgs/{orgId}/till/customers', 'get'>[number];
export type Quote = Ok<'/v1/orgs/{orgId}/till/quote', 'post'>;
export type Sale = Ok<'/v1/orgs/{orgId}/sales', 'get'>[number];
export type SaleDetail = Ok<'/v1/orgs/{orgId}/sales/{saleId}', 'get'>;
export type SalesSummary = Ok<'/v1/orgs/{orgId}/sales/summary', 'get'>;
export type CardReaders = Ok<'/v1/orgs/{orgId}/card-readers', 'get'>;
export type Inbox = Ok<'/v1/orgs/{orgId}/inbox', 'get'>;
export type ConversationSummary = Ok<'/v1/orgs/{orgId}/conversations', 'get'>[number];
export type Conversation = Ok<'/v1/orgs/{orgId}/conversations/{conversationId}', 'get'>;
export type ThreadItem = Conversation['thread']['items'][number];
export type ReplyChannel = Conversation['channels'][number];
export type MyConversation = Ok<'/v1/my/orgs/{orgId}/conversation', 'get'>;
export type MyConversationState = Ok<'/v1/my/orgs/{orgId}/conversation/state', 'get'>;

/** What every call through the client resolves to, as far as the helpers here care. */
export type ApiResult<T = unknown> = { data?: T; error?: unknown; response: Response };

/** What to say when a call got no answer at all. */
export const OFFLINE = 'Could not reach the server. Check your connection and try again.';

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

/** A text in the API's error envelope, `{ error: { code, message } }`. A failed call may also carry something else, such as a proxy's page. */
function envelopeText(error: unknown, field: 'code' | 'message'): string | undefined {
  const inner = isRecord(error) ? error.error : undefined;
  const value = isRecord(inner) ? inner[field] : undefined;
  return typeof value === 'string' ? value : undefined;
}

/** Pull the human-readable message out of the API's error envelope. */
export function errorMessage(error: unknown, fallback = 'Something went wrong'): string {
  return envelopeText(error, 'message') ?? fallback;
}

/** The `code` in the API's error envelope, for errors a screen offers a way out of. */
export const errorCode = (error: unknown): string | undefined => envelopeText(error, 'code');

/** The error message of a finished call, or undefined when it succeeded. */
export function failure(result: ApiResult, fallback = 'Something went wrong'): string | undefined {
  return result.response.ok ? undefined : errorMessage(result.error, fallback);
}

/**
 * An id for a request that must not be done twice. crypto.randomUUID exists only on
 * https and localhost; a gym may run its console on plain http in its own network.
 */
export function newRequestId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const hex = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}
