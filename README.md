# OpenJim

Open-source gym management: memberships and billing, scheduling, check-in, workouts, and member apps, with payments behind a provider-agnostic interface.

**Status: broad, and not proven in practice.** Phases 0 to 2 of the build order are built, and much of 3 to 5: workouts, leads, reports, email and texts. Staff work on the web and, on the gym floor, in the mobile app; members join, sign, pay, book, check in and log workouts in the mobile app or on a member page. The Stripe, Square, Resend (email) and Twilio (SMS) adapters have only been tested against models of those services, never the real ones, and the mobile app has not been run on a phone. See [what is built](#what-is-built) and the [build order](docs/architecture.md#10-build-order).

- [Architecture and tech stack](docs/architecture.md)
- [Competitor feature profile](docs/competitor-feature-profile.md)

## Run it

Requires Docker.

```bash
docker compose up --build
```

Open http://localhost:3000, choose **Set up your gym**, and create an account. The API is at http://localhost:4000 and its OpenAPI document at http://localhost:4000/v1/openapi.json.

Before a gym relies on it, read [Running OpenJim yourself](docs/self-hosting.md): passwords and keys, HTTPS, backups, restores and upgrades.

## Develop

Requires Node.js 22+, pnpm 10 and PostgreSQL 16 (or `pnpm db:up` to start one in Docker).

```bash
pnpm install
```

```bash
cp .env.example .env
```

```bash
pnpm build
```

Start the API and worker (applies database migrations on start):

```bash
DATABASE_URL=postgres://openjim:openjim-dev-password@localhost:5432/openjim pnpm --filter @openjim/server dev
```

Start the web app on http://localhost:3000:

```bash
pnpm --filter @openjim/web dev
```

Start the mobile app (Expo). On a real phone, set `EXPO_PUBLIC_API_URL` to your machine's LAN address:

```bash
pnpm --filter @openjim/mobile dev
```

To run the tests, see [CONTRIBUTING.md](CONTRIBUTING.md), which also has the conventions and how to add a module, a migration, an event or a provider.

## Layout

| Path | What it is |
| --- | --- |
| `apps/server` | Fastify API and background worker (one image, `ROLE=api`, `worker` or `all`) |
| `apps/web` | Next.js web app |
| `apps/mobile` | Expo (React Native) app for iOS and Android |
| `packages/contracts` | Permission catalogue, domain event catalogue, API schemas (Zod) |
| `packages/api-client` | Typed client generated from the server's OpenAPI document |
| `packages/provider-kit` | Payment, outside till, email and SMS provider interfaces, fake providers, and the contract tests every adapter must pass |
| `packages/checkin-code` | The members' rotating check-in code (made and verified by the same code), and drawing and reading QR codes |
| `packages/training` | Workout rules shared by the server and both apps: units, scoring and ranking, rep maxes, chart data |
| `packages/ui` | Design tokens shared by web and mobile |
| `providers/payments-stripe` | Stripe adapter |
| `providers/payments-square` | Square adapter (cards; products and stock of Square's register) |
| `providers/email-resend` | Resend adapter (email) |
| `providers/sms-twilio` | Twilio adapter (SMS) |
| `e2e` | Browser tests of the web app and the mobile app's web build |

## What is built

**Platform (phase 0)**

- **Accounts and sessions.** Email and password sign-in; cookie sessions for web, bearer tokens for mobile and API clients; rate-limited sign-in; cross-site write protection.
- **Organizations, locations and custom roles.** Each location has its own time zone, and everyone sees its classes on its clock, wherever they are. Roles are editable sets of permissions; nobody can grant a permission they do not hold, and an organization always keeps one owner. Someone who leaves can be taken off the staff: access ends at once, what they did stays on record.
- **Tenant isolation in the database.** Request code runs under PostgreSQL row-level security, so a query that forgets its organization filter still cannot read another gym's rows.
- **Domain events and jobs.** Every change writes an event in the same transaction; a worker delivers events to subscribers and runs timed jobs (renewals, payment retries, schedule generation).
- **API contract.** OpenAPI is generated from the route schemas, and the web and mobile apps use the generated client.

**Running a gym (phase 1)**

- **People.** Member and lead profiles with search. Members sign up from the gym's public join link; a profile staff created first can only be claimed with a one-time invite code.
- **Families.** Guardians sign, book, buy and check in for children who have no account of their own, on the web and in the app, and get their messages. One person can pay for the others, adults included; they see what they pay for and nothing else. A child who grows up is made an adult and invited to an account of their own.
- **Waivers.** Versioned documents with typed-name signatures. Signatures and the text that was signed are append-only. Changing the text publishes a new version everyone must sign again, and unsigned required waivers block booking and check-in.
- **Plans.** Recurring memberships (weekly, monthly, yearly), class packs and drop-ins, with unlimited or counted class credits. A plan covers every class or chosen class types, with or without open gym. Members see why they cannot book a class and which plans cover it; what a plan covers can change without touching bookings already made.
- **Billing.** OpenJim owns subscriptions and invoices: purchase, renewal, failed-payment retries after 3, 5 and 7 days, cancellation now or at period end, refunds, and payments recorded outside the system (cash, transfer). Every invoice has lines with the tax rate as it was at the sale; sales tax can be added to the price or already in it, renewals use the current rate, and refunds return tax in proportion. Renewals follow the calendar of the gym's time zone. A payment provider only stores payment methods and moves money; card data never reaches OpenJim.
- **Holds and plan changes.** Staff put a membership on hold until a date or until they end it, with an optional fee per billing period. It charges, books and admits nothing meanwhile, and the paid days that were left are added afterwards. Gyms choose whether members can ask for a hold or start one, and within what limits. A membership moves to another recurring plan at its renewal, or now with unused days credited; staff see the exact amounts first, and what is left over is refunded. Gyms can let members change their own plan too, at the renewal or also at once, to the plans marked for it. Members see and confirm what they pay, and never cause a refund: a plan that costs less starts at the renewal. A change at once is possible once in a paid period, credits that were used stay used, and only whoever pays for a membership can change its plan. A membership can start on a later day, and a gym can bill all monthly plans on one day of the month.
- **Scheduling.** Recurring classes that keep their local time across daylight-saving changes, one-off sessions, capacity, cancellation.
- **Coaches.** Profiles members can see, qualifications that expire, weekly hours per location with dates that differ, and time off a manager approves. Assigning a lead or assistants, to one class or all following ones, names what speaks against it: not qualified, lapsed, on leave, busy or outside their hours. The dashboard and the week view show classes without a coach who can make it.
- **Cover.** A coach asks for cover, everyone qualified and free is emailed, and the first to accept gets the class. Managers are told when nobody does in time.
- **A coach's own view.** Their classes on a phone, with who is new, who has not signed a waiver, and check-in. A secret calendar address shows the classes in any calendar app and can be replaced or turned off.
- **Appointments.** Personal training, small groups and intro sessions, in types with a length, price, coaches, time kept free around them, and rules for how late people can book, move or cancel. Free times come from the coach's hours less classes, leave and other appointments. Members pay per session or with a plan that covers the type; staff book, move and cancel on a calendar that shows classes too. Staff can repeat an appointment every 1 to 4 weeks, after seeing what stands in the way of each date, and move or cancel one, the rest or all of a series; each date is paid for by itself. Types marked for it can be booked from a public link without an account, which adds a lead. Coaches keep private notes about their clients.
- **Hours and pay.** Per class, per hour or per person who came, with rates from a date on. A period is reviewed, corrected with a reason, closed for good and exported as CSV. OpenJim pays nobody.
- **Booking and check-in.** Booking checks waivers and membership, holds a class credit, and falls back to a waitlist when full; canceling promotes the next eligible person. Staff, kiosk and self check-in.
- **Check-in rules.** One set of rules for the front desk, kiosks and the app. The gym decides whether an unsigned waiver, a missing membership or a late payment refuses, warns or is ignored. Staff can set a refusal aside with a reason, which is kept.
- **Codes, cards and tags.** The app shows a check-in code that changes every 30 seconds, works without a connection and is accepted once. Staff can give out cards, key tags and NFC tags by typing or scanning their number, and revoke them.
- **Kiosk.** Any tablet with a browser, at `/kiosk`, paired with a one-time code from Settings. It reads codes by camera or keyboard-type scanner, finds people by name and phone digits, and can do nothing but check in at its location. Browsers allow the camera only over https (or on localhost).
- **Check-in from the phone.** Off, from anywhere, or only with the code on a poster or kiosk at the gym.
- **Stripe.** Each gym connects its own Stripe account with its own keys, stored encrypted. Cards and bank accounts are entered on Stripe's hosted page; OpenJim charges them for purchases and renewals, refunds through Stripe, and takes payment results from signed webhooks.
- **Square.** The other choice: each gym connects its own Square account and one of its locations. Cards are entered in Square's own fields inside the web app; charges, renewals, refunds and signed webhooks work as with Stripe.
- **Web console** for staff, a public join page and a compact member page.
- **Mobile app** for members: join, sign, buy, book, check in, manage membership and profile.
- **Mobile app for staff:** today's classes with their rosters, check-in from the roster, by name or by scanning a code or card (with a reason to let someone in past a refusal), adding someone to a class, and for coaches their own classes, requests to cover and the results of a class. Each role sees what it may do. Someone who is both staff and a member switches between the two, and the phone remembers which. Class times are those of the location.

**Messaging**

- **Sending.** One queue and log for all email and texts: written in the transaction that caused them, sent once, retried with backoff, updated from signed delivery reports. Bounces, spam complaints and STOP block an address. Texts that are not urgent wait for the end of quiet hours at the gym.
- **Consent.** Marketing is opt-in per person and channel, with a history of who agreed when. It carries an unsubscribe link and the gym's postal address.
- **System messages.** Receipts, refunds, failed payments, renewal and class reminders, bookings, waitlist promotions, canceled classes, documents to sign, and for coaches new and changed classes, cover and time off. Gyms can rewrite each one or switch it off.
- **Accounts.** Password reset, email confirmation, and staff invites that give access only when the invited person accepts. A gym never sees messages about someone's account, and its provider cannot carry a reset link for someone who also uses another gym.
- **Broadcasts.** One message to an audience filtered by status, plan or attendance, with counts of who gets it and why others do not.
- **Automations.** Steps with delays that start when someone becomes a lead, joins, first checks in, stays away, runs low on credits or leaves. Conditions are checked again before every step. New ones start paused.

**Workouts**

- **Programming.** A week and month calendar per program, with workouts made of ordered parts, prescribed sets and percentages, scaling levels and coach notes members never receive. Days and weeks can be copied. Workouts are published by hand or at a set time before the day, in the gym's time zone. Gyms start with a movement library and add their own movements and benchmarks.
- **Results.** Members log on the web or in the app, with or without a class, and can edit, delete or keep a result private. Coaches log for a class on the web or in the app. Weights and distances are stored in whole grams and millimetres with the unit that was typed.
- **Leaderboards.** Per part, by level, class and gym-defined groups that members choose to join. Members can stay off them. A full-screen page shows the workout and leaderboard on a gym screen.
- **Records.** Rep maxes per lift, an estimated 1-rep max, benchmark history and charts. They are worked out from the stored results, so an edit or a deletion corrects them. Prescribed percentages show each member's own weight, rounded to loadable plates.

**Shop**

- **Products and stock.** Products with sizes and colors, prices, tax, SKUs, barcodes and categories. Stock is a ledger per location that is only ever added to: received, sold, returned, moved or corrected, each with who did it and why, and what is on hand is its sum. Low-stock marks, and a stocktake that corrects the difference while the till stays open. Two tills cannot both sell the last one unless the product allows it.
- **Till.** At `/till`, made for a tablet: tap, search or scan products; choose a member by name, by check-in code or from whoever just checked in; or sell to a walk-in. Paid with a stored method, also of whoever pays for the member's family, on a card reader, in cash, on a separate card terminal, or on the member's account, which is collected with their next renewal. Discounts per item or per sale carry a reason. Receipts by email.
- **Square's register.** A gym that also sells with Square POS can keep products and stock alike, whatever it charges cards through. It chooses which side owns them; sales and returns count on both. What was changed is in a log, and what cannot be decided, such as two products of the same name, is put to staff.
- **Returns and the day's figures.** Take back all or part, refund it the way it was paid, and put it back in stock or not. A day at a location is added up by payment type. Every sale is an ordinary invoice, so members see it with their others.

**Leads**

- **Pipeline.** Source, campaign, stage, owner, lost reason and next follow-up for every lead, as a list or a board where staff log calls, send templates, book trials and close leads without opening each profile. A timeline of notes, calls, messages, bookings and visits stays with the person when they become a member.
- **Enquiry form.** At `/join/<gym>/enquire`, off until a gym switches it on. Someone the gym already knows gets a note on their timeline and nothing else changes; the sender is not told. Signed one-time forms, a hidden field and limits per address and per gym keep bots out without a third-party service.
- **Free trials.** The gym chooses how many classes, which ones and for how long. A lead books through a link sent to their email, signs the waiver there or on arrival, and gets one trial. It follows the same booking and check-in rules as a membership and shows as a trial on the roster.

**Reports**

- **Revenue, members, attendance and workouts.** Revenue by day of payment with refunds, tax and several currencies kept apart, recurring revenue and what changed it, failed renewals, unpaid invoices; joining, leaving, churn, retention and members at risk; visits, fill rates, no-shows and late cancellations; workout logging. Every figure says on the screen what it counts, and days follow the gym's time zone.
- **Leads, shop, appointments, coaches and messages.** Leads by source, how far they get and how long they take to join; sales, refunds, tax and margin by product, stock value and slow movers; appointments completed, canceled late and missed, by type and coach; coaching hours and pay for any days, from the same figures as the pay periods; messages delivered, bounced and unsubscribed from, by template and automation. A product can have a cost, which each sale keeps, so a new one does not change past margins.
- **CSV files** of every table, safe to open in a spreadsheet.
- **Dashboard and summary email.** The main figures next to those of the period before, and every week or month by email to staff who ask for it. Money needs its own permission.

### Known gaps

- **Stripe is untested against real Stripe.** The adapter's requests and response handling are checked against the SDK's types and an in-memory model. Run the [test-mode checklist](providers/payments-stripe/README.md) with a Stripe test account before taking real payments.
- **Square has not been run against Square itself**, not even its sandbox. Run the [sandbox checklist](providers/payments-square/README.md#manual-sandbox-checklist) first. Members cannot type a card into the mobile app with Square: the app opens the web app for it. Bank debits and card readers are not built. Sales at Square's register change the stock but are not recorded as sales or linked with members, and taxes and categories are not synced.
- **Resend and Twilio are untested against the real services.** Run the checklists in [providers/email-resend](providers/email-resend/README.md) and [providers/sms-twilio](providers/sms-twilio/README.md) before relying on them.
- **Messaging is outbound only.** Replies to texts are recorded as events but there is no inbox. No push notifications yet. A confirmed email address is not required for anything yet.
- The kiosk needs a connection: it says so and recovers by itself, but does not queue check-ins. Bar codes on cards are read by camera only in browsers with a built-in detector; elsewhere the camera reads QR codes, and a scanner reads both.
- **Workouts.** One-off sessions show no workout, because only recurring classes belong to a program.
- **Leads.** A free trial cannot ask for a card. The form asks for name, email, phone and a message; gyms cannot add questions of their own.
- **Shop.** Browsers without a built-in detector, Safari on the iPad among them, read QR codes by camera but not the bar codes on products: connect a scanner there. No online store, purchase orders, cash drawer or receipt printer. Card readers work through Stripe Terminal in theory only, like the rest of the Stripe adapter; tap to pay on a phone is not built.
- The mobile app has only been run as a web build, not on a device or simulator. Scanning on iOS and Android goes through the phone's own code reader (`expo-camera`), which the web build does not use, so that part has not been run at all.
- **Staff in the mobile app.** Asking for cover and taking someone off a roster are on the web only.
- Memberships sold before billing followed the gym's time zone keep renewing by UTC dates. One tax rate per plan: no stacked taxes, exemptions or tax by member address. Discounts exist at the till only.
- Only staff book repeating appointments, for a year at most, and by weeks: there is no "first Monday of the month". Members cancel and move their dates one at a time. How many credits a membership will bring when it renews is not worked out in advance. Appointments booked from the public link are paid at the gym, and carry no fee for canceling late or not coming, because anyone can type someone else's address there.
- Travel time between locations is not considered when a coach has classes at two of them. Coach photos are addresses of pictures kept elsewhere; there are no uploads.

## Putting the enquiry form on a website

Switch the form on in Settings → Enquiries and free trials, add the website's address there, and paste the code it shows:

```html
<script async src="https://app.example.com/embed.js" data-gym="your-gym"></script>
```

Browsers refuse to show the form on any site that is not listed, and every other page of OpenJim on any site at all. `utm_*` parameters of the page around the form are passed on.

To use a form of your own instead, call the API from a listed website or from your server:

1. `GET /v1/public/orgs/<gym>/enquiry-form` when the page opens. It says which fields to ask for and returns a `token`.
2. `POST /v1/public/orgs/<gym>/enquiries` with the token, `firstName`, `lastName`, `email`, and optionally `phone`, `message`, `marketingOptIn`, `source`, `medium` and `campaign`. A token works once, from three seconds after it was issued and for a day.

Set `marketingOptIn` only when the person ticked a box that says so.

## Taking payments with Stripe

1. Set `SECRETS_KEY` (`openssl rand -base64 32`) and `PUBLIC_API_URL` on the server. Keep the key safe: without it stored provider keys cannot be read.
2. In the web console, open Settings → Payment provider and choose Stripe. Register the webhook address shown there in your Stripe account.
3. Enter a restricted secret key and the webhook's signing secret.

Details, required key permissions and the events to subscribe to are in [providers/payments-stripe](providers/payments-stripe/README.md).

## Taking payments with Square

1. Set `SECRETS_KEY` and `PUBLIC_API_URL` as above. Square signs the webhook address, so `PUBLIC_API_URL` must stay what you registered at Square.
2. In the Square Developer Console, create an application. Take the application ID and access token from its Sandbox tab to try it out, or from Production for real payments, and copy the ID of the location to be paid at. The location's currency must be the gym's.
3. In the web console, open Settings → Payment provider and choose Square. Add a webhook subscription at Square with the address shown there.
4. Enter the application ID, access token, location ID and the subscription's signature key.

This has not been run against Square itself. The events to subscribe to, what is not supported and a sandbox checklist are in [providers/payments-square](providers/payments-square/README.md).

## Sending email and texts

In development, leave the settings empty: messages are kept in memory and shown at http://localhost:4000/v1/dev/outbox.

- **The server's sender** carries password resets and email confirmations, and everything else for gyms that have not connected an account of their own. Set `SYSTEM_EMAIL_PROVIDER=resend`, `SYSTEM_EMAIL_FROM`, `RESEND_API_KEY` and `RESEND_WEBHOOK_SECRET`; for texts `SYSTEM_SMS_PROVIDER=twilio` and the `TWILIO_*` settings. All are described in [.env.example](.env.example).
- **A gym's own account** is connected in Settings → Email and texts, and needs `SECRETS_KEY`. In production it is required for marketing, so that one gym's campaigns cannot harm delivery for the others; if you run a single gym, set `SYSTEM_SENDER_ALLOWS_MARKETING=true` instead.
- Without any email sender, staff and member invites still work: the web console shows a link to pass on. Password reset does not.

## License

OpenJim is free software under the [GNU Affero General Public License](LICENSE), version 3 or, at your option, any later version. You may use, change and share it. If you pass on a changed version, or let people use one over a network, you must offer those people its source under the same license. The apps have a "Source code" link for this: set `SOURCE_URL` on the server to where your version is.
