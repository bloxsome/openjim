# OpenJim architecture and tech stack (proposal)

Status: phases 0 to 2 are built, except tap to pay. So are workouts, records, leaderboards and the TV display of phase 3, leads, the inbox, email, SMS, notifications in the app and automations of phase 4, and reporting of phase 5; see the [README](../README.md#what-is-built). The rest is still a proposal. Of the stack below, these are not in use yet: server-sent events (screens ask again on a timer), object storage, full-text search, OpenTelemetry, shadcn/ui and TanStack Query, passkeys and OIDC. Nor are outbound webhooks and API keys, signed documents as PDF files, an audit log, and export of personal data.

The feature scope comes from [competitor-feature-profile.md](competitor-feature-profile.md). This document decides how to build it.

## 1. What drives the design

| Driver | Consequence |
| --- | --- |
| Open source and self-hostable | Few moving parts. One database, one server image, `docker compose up` works for a single gym |
| Web and mobile from the start | One language and one set of types across server, web and mobile |
| Payments behind an abstract interface | Billing logic lives in OpenJim; processors only move money |
| Broad feature surface (11 domains) | A modular monolith, with the code divided by domain, not microservices |
| Automations, webhooks and a public API are core features | Every state change emits a domain event; the API our own apps use is the public API |
| Real-time surfaces (rosters, leaderboards, TV, kiosk) | Server push built in, without an extra broker |
| Gyms outside the US | Multi-currency, time zones per location, and translation from day one |

## 2. Recommended stack

| Layer | Choice | Why |
| --- | --- | --- |
| Language | TypeScript everywhere | Shared types and validation between server, web and mobile; largest contributor pool |
| Monorepo | pnpm workspaces + Turborepo | Standard for mixed web, mobile and server TypeScript |
| Database | PostgreSQL | Transactions for money, row-level security for tenancy, full-text search, queue and pub/sub in one dependency |
| Server | Node.js (current LTS) + Fastify | Fast, small, schema-first; easy to keep as one deployable |
| Validation and API contract | Zod schemas, emitted as OpenAPI | One definition gives runtime validation, API docs, and typed clients |
| Data access | Drizzle ORM with SQL migrations | Typed queries that stay close to SQL, which matters for billing and reporting |
| Background jobs | pg-boss (Postgres-backed queue) | Scheduled billing runs, retries, reminders, automations, with no Redis to operate |
| Real-time | Server-sent events, fanned out with Postgres `LISTEN/NOTIFY` | Enough for rosters, leaderboards and TV; works through proxies |
| Web | Next.js (React), Tailwind, shadcn/ui, TanStack Query | Server-rendered public pages (sales pages, schedules, lead forms) plus the admin app in one codebase |
| Mobile | React Native with Expo, Expo Router | One codebase for iOS and Android; config-driven builds make per-gym branded apps cheap; over-the-air updates |
| Auth | Self-hosted sessions for web, tokens for mobile; email link, password, passkeys; optional OIDC sign-in | No dependency on a hosted identity vendor |
| Files | S3-compatible object storage (MinIO when self-hosting) | Signed waivers, media library, exports |
| Search | PostgreSQL full-text | Member and lead lookup without another service |
| Observability | OpenTelemetry, structured JSON logs | Vendor-neutral |
| Tests | Vitest, Playwright, and a contract suite every provider adapter must pass | Keeps adapters interchangeable |

### Alternatives considered

| Alternative | Why not |
| --- | --- |
| Django or Rails server | Mature and productive, but splits the codebase into two languages and loses shared types with the mobile app |
| Go or Elixir server | Strong runtime, smaller contributor pool for a product this UI-heavy |
| Flutter mobile | Good kiosk and TV story, but a second language and no code sharing with the web app |
| Microservices | Operational cost that self-hosting gyms cannot carry; the domains also share transactions, which separate services could not |
| Redis, Kafka, Elasticsearch | Each is an extra service to run; Postgres covers queue, pub/sub and search at gym scale |
| tRPC or GraphQL as the main API | A documented REST API is itself a feature here; OpenAPI serves third parties and our own clients alike |

## 3. System shape

```mermaid
flowchart LR
  subgraph Clients
    W[Web app<br/>admin, member, public pages, TV]
    M[Mobile app<br/>member, staff, kiosk modes]
    X[Third parties<br/>API and webhooks]
  end
  subgraph Server[OpenJim server - one image, two roles]
    A[API role<br/>REST, SSE]
    K[Worker role<br/>jobs, billing runs, automations]
  end
  DB[(PostgreSQL<br/>data, queue, events)]
  S3[(Object storage)]
  P[Provider adapters<br/>payments, email, SMS, push, door access]
  W --> A
  M --> A
  X --> A
  A --> DB
  K --> DB
  A --> S3
  K --> P
  A --> P
  P -. provider webhooks .-> A
```

- **One image, two roles.** The same container runs as `api` or `worker`. A small gym runs both in one process.
- **Deployment.** `docker compose` with server, web, Postgres and optional MinIO. A Helm chart can follow for hosted multi-gym operators.
- **Cloudflare, in preparation.** `apps/cloudflare` makes one Worker of everything, at one address: `/v1` goes to a Durable Object that runs the same server and worker (`apps/server/src/cloudflare`), the rest to the web app, which OpenNext adapts. PostgreSQL is elsewhere. Databases that are paid by the hour sleep when nobody asks them anything, and a worker that runs asks all the time. There it stops a minute after the last request once everything is done (`shift.ts`). An alarm starts it again when the next known thing is due, after half an hour at the latest. Timed jobs then catch up, so without visitors they can be half an hour late. In Docker the worker runs all the time.

### Repository layout

```
apps/
  server/        Fastify API and worker
  web/           Next.js
  mobile/        Expo app (member, staff, kiosk modes)
packages/
  contracts/     Zod schemas, permission, event and report catalogues
  api-client/    OpenAPI document generated from the server, and the typed client generated from it
  checkin-code/  The rotating check-in code, and drawing and reading QR codes
  training/      Workout units, scoring, ranking and records, shared by server and apps
  ui/            Design tokens shared by web and mobile
  provider-kit/  Adapter interfaces, contract tests, fake providers
providers/
  payments-stripe/  payments-square/  email-resend/  sms-twilio/  push-expo/
```

## 4. Domain modules

The server's code is divided by domain, in `apps/server/src/modules`. What the code follows:

- **One database, shared transactions.** A module may read any table. Most tables are written by one module, but not all: a new person, for example, comes from the front desk, the enquiry form, a family or a public booking, each time in one transaction with the rest of that change.
- **A rule lives in one place.** What several modules have to decide alike is one function, which takes the caller's transaction: whether a person may book a class or an appointment and what pays for it (`eligibility.ts`), whether a coach is free (`coaching/availability.ts`), what stock is on hand (`retail/stock.ts`). Call it instead of writing the rule again.
- **What may happen afterwards goes through events.** Messages and the sync with an outside till follow from events, so the change itself does not wait for them or fail with them.
- **Modules import each other**, also in both directions, mostly for types. Avoid a cycle between files at run time; there is one, between `commerce/ownership.ts` and `retail/catalogue.ts`.

The table divides the domain, not the folders: some modules are single files.

| Module | Covers | Planned |
| --- | --- | --- |
| identity | Users, sessions, roles, permissions, families | |
| org | Organization, locations, settings, brand color | Terminology, logo |
| people | Member and lead profiles, notes | Custom fields, tags |
| catalog | Plans, class packs, credits, products, discounts at the till | Promo codes |
| billing | Subscriptions, invoices, payment attempts, dunning, refunds | |
| payments | Provider registry, payment methods, provider webhooks | |
| scheduling | Class series and sessions, reservations, waitlists, appointments | |
| coaching | Coach profiles, qualifications, availability, time off, cover, hours and pay | |
| attendance | Check-ins from every path | Streaks, milestones |
| documents | Waiver and contract templates, signatures | Signed PDFs |
| retail | Products, the stock ledger, stocktakes, sales and returns at the till, card readers | |
| commerce | Links with an outside till, the counts both sides last agreed on, the sync log | |
| training | Workouts, components, results, records, leaderboards | Habits |
| progression | | Belts, ranks, criteria, promotions |
| crm | Pipeline, lead sources, follow-up dates | Tasks |
| messaging | Email, SMS, broadcasts, inbox, notifications in the app | |
| automation | Triggers, conditions, actions, run history | |
| access | | Door-access rules and sync |
| reporting | Reports, dashboards, exports | |
| platform | Events | Outbound webhooks, API keys, audit log |

## 5. Cross-cutting decisions

### 5.1 Tenancy

Every row carries `org_id`, and most carry `location_id`. PostgreSQL row-level security enforces isolation below the application code. A self-hosting gym is simply an installation with one organization; a hosted operator runs many in the same database. Multi-location is the same mechanism, which covers a gap in both competitors' published material.

### 5.2 Roles and permissions

Permissions are fine-grained strings such as `billing.refund` or `training.program.edit`. Roles are named sets of permissions, shipped with sensible defaults and fully editable. Neither competitor documents custom roles.

#### Families

Staff link people of a gym into a family. A person is in one family at most, as a guardian, another adult or a child.

- A guardian acts for the children, and for nobody else. A request to a `/my` route names the child in the `x-person-id` header. Only `auth.personContext` reads it, and `access.test.ts` tries it on every `/my` route, new ones included.
- One person can pay for the family. Being billed for somebody shows that membership and its invoices, and nothing else about them. An invoice says whom it is for (`person_id`) and who is asked when that is someone else (`payer_id`).
- A child has no account. Waivers are signed by a guardian, which counts until the child is made an adult. Messages about a child go to a guardian.
- Nobody leaves or stops paying while a membership is still charged to the payer's method, and no child is left without a guardian.

### 5.3 Events, webhooks and automations

One mechanism serves three features.

1. A module changes state and writes a domain event to an outbox table in the same transaction.
2. The worker delivers each event to subscribers: messages, the automation engine and the sync with an outside till. Outbound webhooks and real-time channels are to be further ones.
3. The event catalogue in `packages/contracts` is versioned and published with the API docs.

Because webhooks and automations read the same events, anything the product can react to internally is also available to third parties.

#### The inbox

A gym has one conversation with each person, and one with each number that nobody is known by. `messages` stays the queue and log of what is sent; `conversation_messages` holds what people wrote, in either direction, and points to the queue for delivery. What OpenJim sends on its own is read from the log when a conversation is shown and does not change its order.

- **Whose text it is.** An answer goes where staff last wrote to that number, within 30 days, so that a guardian's answer about a child lands with the child. Otherwise a number belongs to whom staff linked it to, or to the only person who has it. A number that several people share stays a conversation of its own, naming them.
- **The server's shared number** cannot say which gym is meant. A text is given to the only gym that texted that number from it in the last 90 days, or to the only gym on the server. Otherwise its words are kept nowhere, since a guess would show one gym what was written to another. STOP counts for all of them either way.
- **Email** is matched by a secret address per conversation, never by its sender, which anybody can make up. An email from an address that is not the person's is marked. Only text is stored; HTML is reduced to its words.
- **Members** see only what was written in the app. A phone number can be shared, so texts and email stay with staff. What was written with guardians stays hidden from a child who later has an account of their own.
- **Writing** locks the person, then the conversation, as deleting an account does. Whoever a conversation is assigned to is locked before both. Whose number it is is decided under a lock on the number. An answer carries the last message its writer had seen, and is refused if a colleague has answered since.
- **Limits.** 30 messages an hour are kept per conversation, and 60 new unknown numbers an hour per gym. Provider ids make a repeated report count once.
- **Permissions.** `inbox.read` and `inbox.reply`. The default Admin and Front desk roles were given both if they could already read and send messages; coaches and custom roles were not.
- **Events.** `message.received` for whatever comes in, with `needsAnswer` when staff should be told; `conversation.answered` when staff reply.

### 5.4 API

- REST, described by OpenAPI generated from the Zod schemas.
- First-party apps use the same endpoints as third parties, so the public API cannot fall behind.
- API keys and OAuth clients are scoped by the same permission strings as users.
- Full write access to billing, which Wodify's API lacks.

### 5.5 Money and time

- Amounts are integers in minor units with an ISO currency code. No floating point. How many decimals a currency has is one fixed table, `packages/contracts/src/money.ts`, never `Intl`, whose answer changes between versions. An adapter converts where its provider counts differently, and a currency the provider does not list is refused when it is connected and when a plan is made. A charge is refused only where the adapter is not sure of the provider's unit.
- Every billing mutation carries an idempotency key.
- The ledger is append-only; corrections are new entries.
- Times are stored in UTC; each location has a time zone, and schedules are defined in local time.
- Whether a coach is free is answered in one place, `modules/coaching/availability.ts`: weekly hours and dated exceptions at each location, less approved time off, classes (recurring ones also beyond the weeks that exist as sessions) and appointments with their buffers. Whatever gives a coach something to do first locks their `coach_profiles` row.
- An appointment is its own record, not a class. A price is charged before the appointment is announced; while a charge has no outcome, the time is held and `appointments.settle` finishes it.
- Repeating appointments are separate appointments, created up front, whose bookings share an `appointment_series`. Whoever books or moves a series sends the exact dates with the problems they were shown and accept; anything else that stands in the way refuses the whole request. A date that nothing has paid for yet says so in `pay_with`, and `appointments.pay` pays for it: with a plan as soon as one covers it, or with an invoice at the agreed price when canceling begins to cost something, a day ahead at the latest. The events of single dates carry `seriesId`, and one `appointment_series.*` event leads to the one message about them all.
- What was paid does not change: closing a pay period copies its lines, and later corrections go into the next period.

## 6. Payments

### 6.1 Principle

OpenJim owns the subscription engine: billing day, proration, credits per cycle, holds, plan switches, retries. Providers are asked only to store a payment method and move money. Provider-native subscription products differ too much to hide behind one interface.

Card data never touches OpenJim. Each adapter supplies the provider's hosted fields or checkout, and OpenJim stores only tokens.

### 6.2 Interface sketch

```ts
interface PaymentProvider {
  readonly id: string;                       // "stripe", "square", ...
  capabilities(): ProviderCapabilities;      // what this provider and account support

  connect(org: OrgRef): Promise<ConnectSession>;            // onboarding, per organization
  createCustomer(input: CustomerInput): Promise<ProviderCustomerRef>;

  beginMethodSetup(c: ProviderCustomerRef, kind: MethodKind): Promise<ClientSetupPayload>;
  completeMethodSetup?(c: ProviderCustomerRef, token: string): Promise<MethodSetupResult>;  // forms that return a one-time token
  listMethods(c: ProviderCustomerRef): Promise<PaymentMethod[]>;
  detachMethod(m: PaymentMethodRef): Promise<void>;

  charge(input: ChargeInput): Promise<ChargeResult>;        // on- or off-session, idempotent
  refund(input: RefundInput): Promise<RefundResult>;

  createCheckout(input: CheckoutInput): Promise<CheckoutSession>;   // hosted or embedded

  // Only when capabilities().inPerson is not empty; the rest only when it includes "reader".
  beginInPersonPayment?(input: InPersonInput): Promise<InPersonSession>;
  listReaders?(): Promise<CardReader[]>;
  registerReader?(input: RegisterReaderInput): Promise<CardReader>;
  presentOnReader?(payment: ReaderPaymentRef): Promise<void>;
  readerPaymentState?(payment: ReaderPaymentRef): Promise<InPersonState>;
  cancelReaderPayment?(payment: ReaderPaymentRef): Promise<InPersonState>;

  submitDisputeEvidence?(input: DisputeEvidence): Promise<void>;
  listPayouts?(range: DateRange): Promise<Payout[]>;

  parseWebhook(req: RawRequest): Promise<PaymentEvent[]>;   // normalized events
}

interface ProviderCapabilities {
  methods: MethodKind[];            // card, bank_debit, wallet, ...
  offSessionCharges: boolean;
  inPerson: ("reader" | "tap_to_pay")[];
  surcharge: boolean;
  partialRefunds: boolean;
  savesMethodAtCheckout: boolean;
  disputes: boolean;
  payoutReporting: boolean;
  currencies: string[];
  testMode: boolean;
}
```

- **Capabilities, not lowest common denominator.** The UI hides what the connected provider cannot do, such as bank debit or tap to pay.
- **Normalized events.** `payment.succeeded`, `payment.failed`, `refund.updated`, `dispute.opened`, `payout.paid`. The billing module only sees these.
- **Multiple providers per organization.** A gym can run one for online billing and another at the front desk. Each payment method records which provider holds it.
- **Fake provider.** `provider-kit` ships a deterministic fake for development and tests, and a contract suite that Stripe, Square and community adapters must pass.

### 6.3 In-person payments

**Card readers that the provider's API can drive** need nothing in the client. The payment is written down at the provider first (`beginInPersonPayment`), so that losing that answer loses nothing, and then shown on the reader. The till asks how it is going; a webhook or the retry job finds out when nobody asks. A payment ends only once it can no longer be paid: canceling it at the provider comes before calling it failed. A webhook that reports a declined card is therefore only a reason to ask how the payment is going.

**Tap to pay and Bluetooth readers** need the provider's native mobile SDK, so an adapter can have two halves: a server package and an optional React Native module loaded by the mobile app. This is the one place the abstraction reaches into the client, and it is the main reason to build the mobile app with Expo's native-module support in mind from the start. The exact reader support of each provider's mobile SDK needs checking before the Square adapter is scoped.

### 6.4 Billing run

1. A job every 15 minutes selects the subscriptions whose period has ended. Periods end by the calendar of the gym's time zone.
2. For each, it advances the period and writes an invoice from the plan, at the price agreed at the sale and today's tax, in one transaction.
3. It then charges through the provider with an idempotency key.
4. On failure it tries again after 3, 5 and 7 days, and at once when the card is changed. It tells whoever pays, and ends the membership when the last try fails. Every step emits an event.
5. Each cycle also grants plan credits. Holds have a job of their own.
6. What the member bought at the till on their account is charged at the same time, with the membership's payment method. These stay invoices of their own rather than lines of the renewal: they are written when the goods leave, and a purchase that cannot be collected must not cost anyone their membership.

A membership on hold is not due: the period it interrupted stays as it is until the hold is over, and then its end moves by the days on hold. Whether it is on hold is decided by the dates, not by whether a job has run. A plan switch in the middle of a period is an invoice of its own, with the new plan and a credit for unused days; the membership changes when that payment is accepted, and until the outcome is known neither the renewal nor another change may touch it. Credit that exceeds the charge is refunded, never kept as a balance.

Members change their own plan through the same quote, invoice and charge, where the gym allows it (`billing_settings.member_plan_changes`, `plans.members_may_choose`). More is refused than for staff, because nobody looks at it first:

- Nothing is paid back. A plan worth less than the time already paid for starts at the renewal, as canceling takes effect at the end of the period.
- One change at once in a paid period, by whomever. Class credits follow the money: the old plan's for the days gone and the new plan's for the days to come, less what was used. `plan_switches.credits` holds what a member's change adds to the credits left when the payment is accepted, so that a class booked in between still counts.
- Bookings the new plan does not pay for have to be canceled first.
- Whoever pays decides, since it is their price. They are not told that a booking of another adult stands in the way.
- Members cannot withdraw or replace what staff have planned. Staff can do both with what a member planned, and the member is told.

### 6.5 The shop

- **Stock is a ledger.** `stock_movements` can only be added to, and nothing stores a total. Whatever takes stock away locks the variants first, in the order of their ids, and then adds up the ledger, so two sales of the last one follow each other and the second is refused.
- **A sale is an invoice with product lines.** The invoice, the sale and the stock it takes are written in one transaction, and the payment is then collected by the same code as any other. When it is declined at the till, the invoice becomes void and the stock comes back. A bank debit that was accepted and bounces later leaves an open invoice: the goods are gone.
- **A return** writes what came back, the stock and a reserved refund together. A refund the provider rejects undoes the other two.

## 7. Clients

### 7.1 Web

| Area | Audience | Notes |
| --- | --- | --- |
| Admin | Owners and staff | Everything configurable lives here |
| Member portal | Members | Signup, purchases, billing self-service, booking |
| Public pages | Prospects | Plan sales pages, schedule, lead forms; server-rendered and embeddable on a gym's own site |
| TV display | In-gym screen | Roster, workout, leaderboard; a full-screen route, no separate app |

### 7.2 Mobile

One Expo app with three modes selected by role and device setting:

- **Member:** booking, check-in, payments, workout logging, progress, chat, feed.
- **Staff:** rosters, single and bulk check-in, notes, sales, appointments.
- **Kiosk:** built as a web page (`/kiosk`) on a paired device instead, so that any tablet works without an app store. Waivers, purchases and an offline queue are not built.

Branding (name, icon, colors, link scheme, version, server URL) is build-time configuration, so a gym's branded app is the same code with a different config file. A gym also sets its color in Settings. Every web page of a known gym uses it, and so does the mobile app for the gym it shows, unless its build has a color of its own. Notifications are described in [8.3](#83-notifications-in-the-app).

## 8. Provider adapters beyond payments

The same pattern applies wherever a gym should be able to choose a vendor.

| Port | First adapters |
| --- | --- |
| Payments | Stripe (built), Square (cards built); neither run against the real service |
| Outside till (products and stock) | Square (built) |
| Email | Resend (built), SMTP |
| SMS | Twilio (built) |
| Push | Expo push service (built); not run against the real service |
| Door access | Kisi |
| File storage | S3-compatible |
| Accounting export | CSV first, then QuickBooks |
| Calendar | iCal feed |

### 8.1 An outside till

A gym may sell at Square's register as well as at OpenJim's. The commerce port reads and writes an outside catalogue and stock and lists what its register sold. The `commerce` module decides everything else.

- **One side owns products and stock**, chosen by the gym. Its names, prices, variants and counts win. Sales and returns count on both sides whoever owns them. Any other change of stock counts only on the side that owns it, and is put back on the other.
- **Three counts, not two.** For every variant at every location the count both sides last agreed on is stored. What the ledger has moved since is sent as a change, never as a count; what the other side has moved since goes into the ledger with its source. Copying one count over the other would undo sales.
- **Links go by id.** Renames follow. The first match is by barcode, SKU, then exact name, and only when there is one candidate on each side; otherwise a person decides. An item is taken for deleted only when the outside system says so, never because it is missing from a list. OpenJim deletes nothing there.
- **Webhooks are hints.** They mark the gym as due and the worker reads the current state, so late, repeated and lost ones do no harm. Everything is compared every 15 minutes (stock) and every hour (products) anyway.
- **Sent once.** A change of stock is stored with its key before it is sent, and sent again under that key until there is an answer. A sale is written down under the outside system's id for it. A lease lets one worker compare a gym at a time; a revision on each count keeps what was read earlier from being applied after a newer write.
- **Staff see it.** Every change is in a log, and what needs a person stays open until it is settled or goes away.

### 8.2 Check-in readers and door access

**Readers.** A reader yields a text and nothing else (`apps/web/components/readers.tsx`, and `Scanner` in the mobile app). The camera and scanners that type like a keyboard are the first two. Browsers share one camera reader (`packages/checkin-code/src/camera.ts`); on iOS and Android the phone's own is used. The server finds out what the text is: a member's rotating code by its form, anything else by its hash among the gym's cards and tags. A new reader, such as Web NFC or a serial device, is one more function that calls `onRead`; the rules, the API and the kiosk's screens do not change.

- **Fobs and cards.** Most yield a fixed serial number, which can be copied with cheap equipment. That is good enough for attendance and not for an unattended door. Reader models write the same number differently (byte order, decimal or hex), so tags are assigned with the kind of reader that is used at the door.
- **Phone wallets.** Apple and Google passes need a certificate or issuer account per operator, and reading them by NFC needs approved hardware. A pass that shows a bar code would be static and so copyable. The rotating code covers phones until a gym needs passes; a pass would become one more kind in `checkin_credentials`.
- **Door controllers.** A controller decides at the door, often offline, so it needs to be told in advance who may enter. That is a provider adapter and not a reader.

**The access-control port** (not built) would look like this:

```ts
interface AccessControlProvider {
  readonly id: string;
  /** Who may open which doors from now on. Repeating a call changes nothing. */
  grant(input: { personRef: string; credentials: AccessCredential[]; doors: string[]; until?: Date }): Promise<void>;
  revoke(input: { personRef: string }): Promise<void>;
  openDoor?(input: { door: string; idempotencyKey: string }): Promise<void>;
  /** Entries and refusals reported by the controller. */
  parseWebhook(req: RawRequest): Promise<AccessEvent[]>;
}
```

A subscriber keeps grants in step from the membership, document and `checkin_credential.*` events. A door that opens on check-in listens to `checkin.created`. An entry the controller reports becomes a check-in through the same function as every other, so the gym's rules stay in one place.

### 8.3 Notifications in the app

- **A notification is a message** in the same queue and log as email and texts, one for each account, with templates the gym can edit. The catalogue says which email it belongs to (`beside`); whatever sends the email also sends the notification. Something without an email calls `messenger.push.notify`.
- **New messages in the inbox** go to the phones of all staff who may answer, or of whom the conversation is assigned to if that phone can be reached, once until they are read. Staff have to ask for the email, so this notification stands alone (`notify`). It says neither who wrote nor what.
- **It never replaces the email.** No service says whether a phone showed it, only that Apple or Google took it. A text about the same thing waits up to 20 minutes for that word, and is left out once the email has gone and a phone was reached. A failed payment always sends its text. Without a phone, or without a push service on the server, nothing changes.
- **Phones belong to sessions, not to gyms.** `push_devices` has no `org_id`, and code working for a gym cannot read it. It can ask one question, whether an account it knows can be reached. Signing out, or whatever else ends the session, ends its notifications, and a token that turns up in another session leaves the first.
- **Little is said.** Others can read a locked phone, so there are no amounts, full names, notes, reasons or kinds of appointment, and templates cannot ask for the fields that hold them.
- **Links are ids, and are not trusted.** The app takes only the screens listed in `packages/contracts/src/push.ts`, for the signed-in account, a gym it belongs to and a child it looks after, and then turns to that gym, person and mode.
- **When.** Quiet hours hold what is not urgent. What is about a class or appointment is not sent once that has begun, nor what is about a message once that has been read. One whose outcome is unknown is not sent again, and one that was due more than 12 hours ago, as after a restored backup, is left out.

## 9. Security and compliance

- No card data stored or transmitted by OpenJim; tokens only.
- A signature is stored with the typed name, the account that was signed in, time, IP address, browser and document version. Signatures and the text that was signed can only be added to by request code.
- Secrets for provider accounts encrypted at rest with a key supplied by the installation.

- People delete their account themselves; see 9.1.

Planned, not built:

- Signed documents rendered to PDF and hashed.
- An audit log for billing, role and membership changes. Until then, the events in `outbox_events` say what changed and when, and mostly not who did it. They are kept for a year.
- Personal-data export per member.

### 9.1 When someone deletes their account

The login is deleted, at all gyms at once. In each gym the profile stays as a row without a name ("Deleted member"), because the gym's books hang on it. `modules/account-deletion.service.ts` does it. Its test lists every column that refers to a person or an account, and fails when a new one is not decided on: decide, then add it there and here.

It is refused, with nothing changed, for the only owner of a gym, while a payment is pending or an invoice open, for the only guardian of a child, for whoever pays for the running membership of someone else, and when an appointment is so close that canceling it costs something. Someone on the staff loses their access as when a colleague removes them. Memberships end at once without a refund, bookings are canceled as if the person did it in time, and the payment provider is asked to forget the payment methods.

A provider that does not answer stops it before anything has ended, and can be asked again. One that refuses the gym's keys, or is no longer installed, does not: that could keep the account for good. The payment methods are then removed here only, and everyone who can manage memberships gets an email with the provider's id of the customer, so that they remove them there. Adapters tell the two apart with `ProviderAccessError`.

| | Removed | Kept |
| --- | --- | --- |
| Account | `users`, `sessions`, `user_tokens`, `push_devices`, `push_preferences`, account messages and the notifications they got. Someone who has coached leaves a `users` row without address, name or password, because their pay hangs on it | |
| Profile | In `people`: name, email, phone, notes, invite, where they came from as a lead, link to the account. `person_activities`, `client_notes` about them, `family_members`, `person_divisions`, `checkin_credentials`, `kiosk_visits`, `trial_links`, the address in `trials`, `staff_invites` to their address | When they joined and became a member |
| Money | `payment_methods`, `provider_customers`. The reason for leaving in `subscriptions`, reason and note of `membership_holds` | `subscriptions`, `invoices`, `payments`, `refunds` with their notes, sales |
| Visits | The note at a check-in, the link and the request hash in `appointment_bookings` | `reservations`, `checkins`, `appointment_bookings`, `appointment_series` |
| Training | `results`, `manual_lifts`, `training_preferences` | |
| Messages | Address, name, subject, text, provider's report and request hash in `messages` to them (`person_id`, or the address they sign in with) and about them (`about_person_id`). What is queued is canceled. `message_suppressions`, unless someone else at the gym has the address | That a message was sent and when, `message_consents`, `automation_runs`. Messages to others that only mention them, see below |
| Inbox | Their conversation in `conversations` and `conversation_messages` with everything in it, `conversation_numbers`, and conversations with a number that only they have. In the conversation about a child: what they wrote as its guardian, and what was sent to them. What was sent to that number, and notices to staff that name it, in `messages` | The rest of a conversation about a child. Answers they wrote as staff, without who wrote them |
| Documents | | `signatures` as they were signed, with name, IP address and browser: they are evidence |
| Coaching | In `coach_profiles`: name, photo, text. Qualifications, notes about and by them, hours, time off, calendar feed, report summaries, `inbox_notices`, the note of a cover request and its request hash | Classes and appointments they gave, `coach_pay_rates`, `pay_lines` and `pay_corrections` with the name |
| Events | What people wrote and from where, what a provider said about an address, and the source of a lead, in `outbox_events` | Ids, amounts and times. Copies of recent events in the job queue go within about two weeks |

A text that comes later from their number is one from a number nobody is known by, and starts a conversation of its own. An email to the address of the old conversation goes nowhere.

Triggers (`0047_deleted_people.sql`, `0049_inbox.sql`) refuse to add anything new to a deleted person or to change their profile, whichever way it comes: a late webhook, a job, or a colleague with the page still open. Fees and visits from before may still be recorded.

A `request_hash` goes where what was asked for held names, addresses or words about someone: a short text can be guessed from its hash. Those of a series and a sale are of what stays in the books anyway.

Messages are never found by a name in them: two people can have the same name, and someone can be called like the gym. So these stay as they were sent, because they belong to whoever got them: a coach's name in clients' confirmations and in notices to colleagues, a notice to a coach about several clients at once, and notices about someone from before `about_person_id` was recorded.

The apps have one screen each for it (`/delete-account`), outside the member and staff areas, so that everyone with an account reaches it.

One last email confirms it. Its address is erased as soon as it has been sent or has failed.

## 10. Build order

Each phase ends with something a gym could use.

| Phase | Scope |
| --- | --- |
| 0. Foundation | Monorepo, auth, organizations and locations, roles, event outbox, job queue, API contract pipeline, provider kit with fake payment provider |
| 1. Run a gym | People, plans, subscriptions and billing engine, Stripe adapter, class scheduling, reservations and waitlists, check-in, waivers, admin web, member app |
| 2. Front desk | Square adapter, in-person payments, retail and inventory, appointments, family accounts, holds and plan switches, staff and kiosk modes |
| 3. Training | Workout builder, result logging, records, leaderboards, TV display, belts and ranks, habits |
| 4. Growth | Lead pipeline, inbox, email and SMS, automation builder, public sales pages and lead forms |
| 5. Platform | Outbound webhooks and API keys for third parties, reporting and exports, door access, milestones and attendance clubs |

Deliberately out of scope for now: managed websites, heart-rate hardware, AI assistants, marketplace bookings, and a programming-partner marketplace.

## 11. Decisions needed

1. **License.** Decided: AGPL-3.0-or-later for the whole repository, so that hosted forks stay open. Still open is app-store distribution: store terms can conflict with the AGPL, so once others have contributed, publishing the mobile app may need their permission or an exception in the license.
2. **Hosted offering.** Whether the project will also run a hosted multi-gym service. The tenancy model supports both; the answer affects how much operator tooling to build early.
3. **First payment provider.** The plan above starts with Stripe and adds Square in phase 2. If Square matters more to the first target gyms, the order can swap.
4. **First gym type.** CrossFit-style gyms pull phase 3 forward; martial arts academies pull belts and family accounts forward.
