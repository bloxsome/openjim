import { createHmac, randomUUID } from 'node:crypto';
import { createApiClient, type ApiClient, type paths } from '@openjim/api-client';
import { API } from './env.ts';
import { SQUARE } from './square.ts';
import { dateIn, inDays, ZONE } from './time.ts';

export const PASSWORD = 'correct-horse-battery';

type Body<P extends keyof paths, M extends keyof paths[P]> = paths[P][M] extends { requestBody?: { content: { 'application/json': infer T } } } ? T : never;

/** The body of a call that must succeed; otherwise an error with the server's answer in it. */
export async function ok<T>(call: Promise<{ data?: T; error?: unknown; response: Response }>): Promise<T> {
  const { data, error, response } = await call;
  if (!response.ok) throw new Error(`${response.status} from ${response.url}: ${JSON.stringify(error)}`);
  return data as T;
}

const client = (token?: string) => createApiClient({ baseUrl: API, getToken: () => token });

let counter = 0;
const run = `${Date.now().toString(36)}${randomUUID().slice(0, 4)}`;
/** Different in every call, worker and run, so tests never meet each other's data. */
export const unique = (word: string) => `${word}-${run}-${++counter}`;
export const newEmail = (name: string) => `${unique(name.toLowerCase())}@example.com`;

/** Someone with an account: what is needed to sign them in, and to call the API as them. */
export interface Actor {
  userId: string;
  name: string;
  email: string;
  token: string;
  api: ApiClient;
}

const actor = (session: { token: string; user: { id: string; name: string; email: string } }): Actor => ({
  userId: session.user.id,
  name: session.user.name,
  email: session.user.email,
  token: session.token,
  api: client(session.token),
});

/** Something the development providers report having received, signed as they sign it. */
async function report(path: string, secret: string, event: object): Promise<void> {
  const body = JSON.stringify({ events: [{ type: 'inbound', providerMessageId: randomUUID(), ...event }] });
  const headers = { 'content-type': 'application/json', 'x-fake-signature': createHmac('sha256', secret).update(body).digest('hex') };
  const { status } = await fetch(`${API}/v1/webhooks/${path}`, { method: 'POST', headers, body });
  if (status !== 204) throw new Error(`${status} for a report to ${path}`);
}

let lastNumber = 1_000_000 + Math.floor(Math.random() * 8_000_000);
/** A phone number no other test uses. */
export const newPhone = () => `+1555${++lastNumber}`;

export type Member = Actor & { personId: string };

/** A gym of the test's own, set up through the API. Everything here is a shortcut for what the screens do. */
export class Gym {
  private constructor(
    readonly id: string,
    readonly slug: string,
    readonly name: string,
    readonly owner: Actor,
  ) {}

  static async create(word = 'Gym'): Promise<Gym> {
    const name = unique(word);
    const session = await ok(client().POST('/v1/auth/register', { body: { orgName: name, name: 'Olive Owner', email: newEmail('owner'), password: PASSWORD, defaultCurrency: 'USD' } }));
    const { org } = session.memberships[0]!;
    return new Gym(org.id, org.slug, name, actor(session));
  }

  private get path() {
    return { orgId: this.id };
  }

  async setBrandColor(brandColor: string): Promise<void> {
    await ok(this.owner.api.PATCH('/v1/orgs/{orgId}', { params: { path: this.path }, body: { brandColor } }));
  }

  /** Takes payments with the fake provider's test cards. */
  async takePayments(): Promise<void> {
    await ok(this.owner.api.PUT('/v1/orgs/{orgId}/payment-provider', { params: { path: this.path }, body: { provider: 'fake' } }));
  }

  /** Takes payments through the made-up Square. */
  async connectSquare(): Promise<void> {
    await ok(this.owner.api.PUT('/v1/orgs/{orgId}/payment-provider', { params: { path: this.path }, body: { provider: 'square', credentials: SQUARE } }));
  }

  /** Someone texts the gym's number. */
  receiveText(from: string, body: string): Promise<void> {
    return report(`sms/fake-sms/${this.id}`, 'fake-sms-secret', { from, to: '+15559990000', body });
  }

  /** What marketing needs, and no quiet hours, so that nothing depends on the time of day. */
  async allowMarketing(): Promise<void> {
    await this.setMessaging({ postalAddress: '1 Main Street', quietStart: '00:00', quietEnd: '00:00' });
  }

  async setMessaging(body: Body<'/v1/orgs/{orgId}/messaging', 'patch'>): Promise<void> {
    await ok(this.owner.api.PATCH('/v1/orgs/{orgId}/messaging', { params: { path: this.path }, body }));
  }

  /** Quiet hours that began an hour ago and last a few more. Without a location a gym's clock is UTC. */
  async setQuietNow(): Promise<void> {
    const hour = (offset: number) => `${String((new Date().getUTCHours() + 24 + offset) % 24).padStart(2, '0')}:00`;
    await this.setMessaging({ postalAddress: '1 Main Street', quietStart: hour(-1), quietEnd: hour(3) });
  }

  addTemplate(body: Body<'/v1/orgs/{orgId}/message-templates', 'post'>) {
    return ok(this.owner.api.POST('/v1/orgs/{orgId}/message-templates', { params: { path: this.path }, body }));
  }

  addLocation(name = 'Main Floor', timezone = ZONE) {
    return ok(this.owner.api.POST('/v1/orgs/{orgId}/locations', { params: { path: this.path }, body: { name, timezone } }));
  }

  addWaiver(name = 'Liability Waiver', body = 'I take part at my own risk.') {
    return ok(this.owner.api.POST('/v1/orgs/{orgId}/documents', { params: { path: this.path }, body: { name, body, required: true } }));
  }

  addMonthlyPlan(name = 'Monthly Unlimited', priceAmount = 4999, extra: Partial<Body<'/v1/orgs/{orgId}/plans', 'post'>> = {}) {
    return ok(this.owner.api.POST('/v1/orgs/{orgId}/plans', { params: { path: this.path }, body: { name, kind: 'recurring', priceAmount, intervalUnit: 'month', ...extra } }));
  }

  setBilling(body: Body<'/v1/orgs/{orgId}/billing-settings', 'patch'>) {
    return ok(this.owner.api.PATCH('/v1/orgs/{orgId}/billing-settings', { params: { path: this.path }, body }));
  }

  addPack(name = '10 Class Pack', classCredits = 10, priceAmount = 12_000) {
    return ok(this.owner.api.POST('/v1/orgs/{orgId}/plans', { params: { path: this.path }, body: { name, kind: 'pack', priceAmount, classCredits, expiresAfterDays: 90 } }));
  }

  addClass(locationId: string, name: string, startsAt: Date, capacity = 8, coachUserId?: string) {
    return ok(
      this.owner.api.POST('/v1/orgs/{orgId}/class-sessions', {
        params: { path: this.path },
        body: { locationId, name, startsAt: startsAt.toISOString(), durationMinutes: 60, capacity, coachUserId },
      }),
    );
  }

  /** A class at six in the morning every day from today. */
  addSeries(locationId: string, name: string) {
    return this.addDaily(locationId, name, { startTime: '06:00', startsOn: dateIn(0) });
  }

  /** Staff who coach, with a profile. At a location, they work from six in the morning to ten in the evening, every day. */
  async addCoach(name: string, locationId?: string): Promise<Actor> {
    const coach = await this.addStaff('Coach', name);
    const path = { ...this.path, userId: coach.userId };
    await ok(this.owner.api.PUT('/v1/orgs/{orgId}/coaches/{userId}', { params: { path }, body: { name, photoUrl: null, bio: null, active: true, classTypeIds: null } }));
    if (!locationId) return coach;
    const weekly = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ locationId, weekday, startTime: '06:00', endTime: '22:00' }));
    await ok(this.owner.api.PUT('/v1/orgs/{orgId}/coaches/{userId}/hours', { params: { path }, body: { weekly } }));
    return coach;
  }

  async removeStaff(userId: string): Promise<void> {
    await this.owner.api.DELETE('/v1/orgs/{orgId}/members/{userId}', { params: { path: { ...this.path, userId } } });
  }

  addAppointmentType(name = 'Personal training', extra: Partial<Body<'/v1/orgs/{orgId}/appointment-types', 'post'>> = {}) {
    return ok(
      this.owner.api.POST('/v1/orgs/{orgId}/appointment-types', { params: { path: this.path }, body: { name, durationMinutes: 60, priceAmount: 6000, startEveryMinutes: 60, ...extra } }),
    );
  }

  /** Ten sessions of one appointment type, and nothing else. */
  addTrainingPack(appointmentTypeId: string, name = '10 sessions') {
    return ok(
      this.owner.api.POST('/v1/orgs/{orgId}/plans', {
        params: { path: this.path },
        body: { name, kind: 'pack', priceAmount: 50_000, classCredits: 10, classTypeIds: [], appointmentTypeIds: [appointmentTypeId], openGym: false },
      }),
    );
  }

  bookAppointment(body: { personId: string; typeId: string; coachUserId: string; locationId: string; startsAt: Date }) {
    return ok(
      this.owner.api.POST('/v1/orgs/{orgId}/appointments', {
        params: { path: this.path },
        body: { ...body, startsAt: body.startsAt.toISOString(), requestId: randomUUID(), payment: { type: 'free' }, override: true },
      }),
    );
  }

  /** The same time every week, whatever stands in the way. */
  repeatAppointment(body: { personId: string; typeId: string; coachUserId: string; locationId: string }, dates: Array<{ date: string; time: string }>) {
    return ok(
      this.owner.api.POST('/v1/orgs/{orgId}/appointment-series', {
        params: { path: this.path },
        body: { ...body, requestId: randomUUID(), payment: { type: 'later' }, everyWeeks: 1, dates: dates.map((d) => ({ ...d, accept: [] })) },
      }),
    );
  }

  /** A profile without an account. */
  addPerson(firstName: string, lastName = 'Tester', extra: Partial<Body<'/v1/orgs/{orgId}/people', 'post'>> = {}) {
    return ok(
      this.owner.api.POST('/v1/orgs/{orgId}/people', {
        params: { path: this.path },
        body: { firstName, lastName, status: 'active', email: newEmail(firstName), ...extra },
      }),
    );
  }

  /** Sell a plan, paid in cash unless a stored card is given. */
  sell(personId: string, planId: string, paymentMethodId?: string) {
    return ok(
      this.owner.api.POST('/v1/orgs/{orgId}/people/{personId}/subscriptions', {
        params: { path: { ...this.path, personId } },
        body: { requestId: randomUUID(), planId, payment: paymentMethodId ? { type: 'method', paymentMethodId } : { type: 'manual', note: 'cash' } },
      }),
    );
  }

  /** One product with this many of each variant on the shelf. */
  async addProduct(locationId: string, name: string, variants: Body<'/v1/orgs/{orgId}/products', 'post'>['variants'], stock = 10) {
    const product = await ok(this.owner.api.POST('/v1/orgs/{orgId}/products', { params: { path: this.path }, body: { name, variants } }));
    if (stock > 0) {
      const lines = product.variants.map((v) => ({ variantId: v.id, quantity: stock }));
      await ok(this.owner.api.POST('/v1/orgs/{orgId}/stock-changes', { params: { path: this.path }, body: { kind: 'receive', requestId: randomUUID(), locationId, lines } }));
    }
    return product;
  }

  /** Sell some of a product to a walk-in for cash. */
  sellProduct(locationId: string, variantId: string, quantity: number, expectedAmount: number) {
    return ok(
      this.owner.api.POST('/v1/orgs/{orgId}/sales', {
        params: { path: this.path },
        body: { requestId: randomUUID(), locationId, personId: null, lines: [{ variantId, quantity }], payment: { type: 'cash' }, expectedAmount },
      }),
    );
  }

  /** A card reader that behaves as its code says. */
  addReader(locationId: string, registrationCode: string, label = 'Desk reader') {
    return ok(this.owner.api.POST('/v1/orgs/{orgId}/card-readers', { params: { path: this.path }, body: { locationId, label, reader: { registrationCode } } }));
  }

  /** A stored card of the fake provider. */
  async addCard(personId: string, providerMethodId = 'pm_fake_ok') {
    const params = { path: { ...this.path, personId } };
    await ok(this.owner.api.POST('/v1/orgs/{orgId}/people/{personId}/payment-methods/setup', { params, body: { kind: 'card' } }));
    return ok(this.owner.api.POST('/v1/orgs/{orgId}/people/{personId}/payment-methods', { params, body: { providerMethodId } }));
  }

  /** Check someone in to open gym. */
  checkIn(personId: string, locationId: string) {
    return ok(this.owner.api.POST('/v1/orgs/{orgId}/checkins', { params: { path: this.path }, body: { personId, locationId } }));
  }

  /** Book someone whether or not they hold a membership. */
  book(sessionId: string, personId: string) {
    return ok(
      this.owner.api.POST('/v1/orgs/{orgId}/class-sessions/{sessionId}/reservations', { params: { path: { ...this.path, sessionId } }, body: { personId, override: true } }),
    );
  }

  /** A member books a class themselves, on what their membership allows. */
  reserve(member: Member, sessionId: string) {
    return ok(member.api.POST('/v1/my/orgs/{orgId}/reservations', { params: { path: this.path }, body: { sessionId } }));
  }

  cancelBooking(reservationId: string) {
    return ok(this.owner.api.DELETE('/v1/orgs/{orgId}/reservations/{reservationId}', { params: { path: { ...this.path, reservationId } } }));
  }

  /** Send one person an email written for them. */
  write(personId: string, body: string) {
    return ok(
      this.owner.api.POST('/v1/orgs/{orgId}/people/{personId}/messages', {
        params: { path: { ...this.path, personId } },
        body: { requestId: randomUUID(), message: { channel: 'email', subject: body, body } },
      }),
    );
  }

  /** A printed code for someone, as a scanner at the kiosk or front desk types it. */
  async addCheckinCard(personId: string): Promise<string> {
    const { value } = await ok(
      this.owner.api.POST('/v1/orgs/{orgId}/people/{personId}/checkin-credentials', { params: { path: { ...this.path, personId } }, body: { kind: 'card_code' } }),
    );
    return value!;
  }

  setCheckin(body: Body<'/v1/orgs/{orgId}/checkin-settings', 'patch'>) {
    return ok(this.owner.api.PATCH('/v1/orgs/{orgId}/checkin-settings', { params: { path: this.path }, body }));
  }

  /** A class every day, at noon from tomorrow unless told otherwise. */
  addDaily(locationId: string, name: string, extra: Partial<Body<'/v1/orgs/{orgId}/class-series', 'post'>> = {}) {
    return ok(
      this.owner.api.POST('/v1/orgs/{orgId}/class-series', {
        params: { path: this.path },
        body: { locationId, name, weekdays: [0, 1, 2, 3, 4, 5, 6], startTime: '12:00', durationMinutes: 60, capacity: 12, startsOn: dateIn(1), ...extra },
      }),
    );
  }

  sessions(days = 20) {
    return ok(
      this.owner.api.GET('/v1/orgs/{orgId}/class-sessions', {
        params: { path: this.path, query: { from: new Date().toISOString(), to: inDays(days).toISOString() } },
      }),
    );
  }

  /** The program every gym starts with. */
  async program() {
    const [program] = await ok(this.owner.api.GET('/v1/orgs/{orgId}/programs', { params: { path: this.path } }));
    return program!;
  }

  /** Publish a workout for a day, in the gym's first program. */
  async addWorkout(date: string, title: string, parts: Body<'/v1/orgs/{orgId}/workouts', 'post'>['parts'], coachNotes: string | null = null) {
    const program = await this.program();
    const workout = await ok(
      this.owner.api.POST('/v1/orgs/{orgId}/workouts', { params: { path: this.path }, body: { programId: program.id, date, title, description: null, coachNotes, parts } }),
    );
    await ok(this.owner.api.POST('/v1/orgs/{orgId}/workouts/publish', { params: { path: this.path }, body: { workoutIds: [workout.id], at: 'now' } }));
    return workout;
  }

  /** What a person agreed to receive, and which of their addresses are blocked. */
  messagingOf(personId: string) {
    return ok(this.owner.api.GET('/v1/orgs/{orgId}/people/{personId}/messaging', { params: { path: { ...this.path, personId } } }));
  }

  async agree(personId: string, body: Body<'/v1/orgs/{orgId}/people/{personId}/messaging', 'patch'>): Promise<void> {
    await ok(this.owner.api.PATCH('/v1/orgs/{orgId}/people/{personId}/messaging', { params: { path: { ...this.path, personId } }, body }));
  }

  /** Someone who signed up through the join page. */
  async addMember(firstName = 'Jamie', lastName = 'Newcomer', extra: Partial<Body<'/v1/public/orgs/{slug}/join', 'post'>> = {}): Promise<Member> {
    const session = await ok(
      client().POST('/v1/public/orgs/{slug}/join', {
        params: { path: { slug: this.slug } },
        body: { firstName, lastName, email: newEmail(firstName), password: PASSWORD, ...extra },
      }),
    );
    return { ...actor(session), personId: session.memberOf.find((m) => m.orgId === this.id)!.personId };
  }

  /** A family of this guardian and a new child, who has nothing but a name. The guardian pays unless told otherwise. */
  async addFamily(guardianId: string, childName = 'Kim', { pays = true } = {}): Promise<{ id: string; childId: string }> {
    const family = await ok(
      this.owner.api.POST('/v1/orgs/{orgId}/families', {
        params: { path: this.path },
        body: { personId: guardianId, role: 'guardian', with: { newPerson: { firstName: childName, lastName: 'Lee' }, role: 'child' } },
      }),
    );
    if (pays) await ok(this.owner.api.PUT('/v1/orgs/{orgId}/families/{familyId}/payer', { params: { path: { ...this.path, familyId: family.id } }, body: { payerId: guardianId } }));
    return { id: family.id, childId: family.people.find((p) => p.role === 'child')!.personId };
  }

  setLeads(body: Body<'/v1/orgs/{orgId}/lead-settings', 'patch'>) {
    return ok(this.owner.api.PATCH('/v1/orgs/{orgId}/lead-settings', { params: { path: this.path }, body }));
  }

  /** What the gym knows about its leads, newest first. */
  leads(query: { stage?: 'new' | 'contacted' | 'trial_booked' | 'won' | 'lost' } = {}) {
    return ok(this.owner.api.GET('/v1/orgs/{orgId}/leads', { params: { path: this.path, query } }));
  }

  roles() {
    return ok(this.owner.api.GET('/v1/orgs/{orgId}/roles', { params: { path: this.path } }));
  }

  /** Staff with one of the gym's roles, invited and accepted. With the email of an account made by `addMember`, that account gets the job. */
  async addStaff(roleName: string, name = 'Sam Staff', email = newEmail('staff')): Promise<Actor> {
    const role = (await this.roles()).find((r) => r.name === roleName);
    if (!role) throw new Error(`No role named ${roleName}`);
    const { url } = await ok(this.owner.api.POST('/v1/orgs/{orgId}/invites', { params: { path: this.path }, body: { name, email, roleId: role.id } }));
    const token = new URL(url).searchParams.get('token')!;
    return actor(await ok(client().POST('/v1/public/invites/accept', { body: { token, password: PASSWORD } })));
  }
}
