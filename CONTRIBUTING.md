# Contributing

## Set up

You need Node.js 22.13+, pnpm 10 and PostgreSQL 16. The [README](README.md#develop) shows how to install, build and start the API, the web app and the mobile app. In development, payments, email, texts and notifications go to fake providers; http://localhost:4000/v1/dev/outbox shows what would have been sent.

The tests write to databases of their own. With the bundled PostgreSQL (`pnpm db:up`), create them once:

```bash
docker compose exec postgres createdb -U openjim openjim_test
docker compose exec postgres createdb -U openjim openjim_e2e
export TEST_DATABASE_URL=postgres://openjim:openjim-dev-password@localhost:5432/openjim_test
```

The database user must be allowed to create databases, because every test file gets a temporary one of its own.

## Layout

| Path | What it is |
| --- | --- |
| `apps/server` | Fastify API and background worker (one image, `ROLE=api`, `worker` or `all`) |
| `apps/web` | Next.js web app |
| `apps/cloudflare` | The server and the web app as one Cloudflare Worker (in preparation) |
| `apps/mobile` | Expo (React Native) app for iOS and Android |
| `packages/contracts` | Permission catalogue, domain event catalogue, API schemas (Zod), currencies, and words both apps use for plans, tax and time zones |
| `packages/api-client` | Typed client generated from the server's OpenAPI document, and the rule for request ids both apps follow |
| `packages/provider-kit` | Payment, outside till, email, SMS and push provider interfaces, fake providers, and the contract tests every adapter must pass |
| `packages/checkin-code` | The members' rotating check-in code (made and verified by the same code), and drawing and reading QR codes |
| `packages/training` | Workout rules shared by the server and both apps: units, scoring and ranking, rep maxes, chart data |
| `packages/ui` | Design tokens shared by web and mobile: colors for light and dark, type, spacing, radii, shadows and motion |
| `providers/payments-stripe` | Stripe adapter |
| `providers/payments-square` | Square adapter (cards; products and stock of Square's register) |
| `providers/email-resend` | Resend adapter (email) |
| `providers/sms-twilio` | Twilio adapter (SMS) |
| `providers/push-expo` | Expo adapter (notifications in the app) |
| `e2e` | Browser tests of the web app and the mobile app's web build |

## Check your change

| Command | What it does |
| --- | --- |
| `pnpm build` | Builds everything; tests and type checks read the built packages |
| `pnpm typecheck` | Checks types |
| `pnpm lint` | Finds likely mistakes (oxlint) |
| `pnpm test` | Runs all tests except the browser tests |
| `pnpm coverage` | Runs the same tests and fails if coverage drops below the thresholds in `vitest.config.mts`; details are in `coverage/index.html` |
| `pnpm e2e` | Builds and starts the API, the web app and the mobile app's web build, and drives them in a browser |
| `pnpm e2e:cloudflare` | Runs the web app's browser tests on the Cloudflare build, in Cloudflare's runtime on your computer |

CI runs all of them. To run a part:

```bash
pnpm --filter @openjim/server exec vitest run schedule
pnpm e2e web/schedule.spec.ts
```

The browser tests need Chromium once: `pnpm --filter @openjim/e2e exec playwright install chromium`. They use ports 4100, 4101, 3100 and 8100 and the database `openjim_e2e`. Set `E2E_API_PORT`, `E2E_SQUARE_PORT`, `E2E_WEB_PORT`, `E2E_MOBILE_PORT` and `E2E_DATABASE_URL` to use others.

## Conventions

**Data**

- Every table that belongs to a gym has `org_id`, foreign keys on `(org_id, id)`, row-level security and grants. Request code reads and writes through `db.withOrg`, so it cannot reach another gym.
- A change and the events about it are written in one transaction.
- Subscribers and jobs must survive running twice, late, and at the same time. One gym or person that fails must not hold up the others.
- A request that creates money, bookings or messages carries a `requestId` made by the client, and sending it again changes nothing. With other content it is refused with `alreadySent()`. Compare what was asked for: the columns that never change afterwards, or where there are none, a `request_hash` (`apps/server/src/lib/requests.ts`).
- Locks are taken in one order: a family before its people, and people before their memberships; people before the conversation with them, and whoever it is assigned to before both; the phones of an account before its messages; a recurring class before its dates, and a class before its coaches and the memberships of the people in it. Several memberships are locked in the order of their ids, and several classes by when they start.
- Money is an integer in the currency's minor unit, whose decimals are those of `currencyDigits` in `packages/contracts/src/money.ts`; do not ask `Intl`.
- Times are `timestamptz`. People see them in the location's time zone, also on the days clocks change.

**Access**

- Every staff route names the permission it needs. Members only ever reach their own data.
- Card data never passes through OpenJim.

**Words and code**

- Errors tell the person what to do. Text in the apps is plain, specific and in sentence case.
- Comments give constraints and reasons, not what the code does. Lines are up to about 140 characters.
- Extend what exists before adding a second way. No dead code, no options nobody uses, no TODOs.

**Look**

- Colors, sizes, radii, shadows and timing come from `packages/ui`. On web they are Tailwind classes named for their purpose (`bg-surface`, `text-muted`, `bg-success-soft text-success`); never a palette class such as `bg-slate-100` or a hex value.
- A gym's brand color can be any color. Use `brand` only as a fill with `brand-text` on it; for text, links, outlines and focus rings use `brand-ink`, which is the brand color adjusted until it can be read.
- Web follows the device's light or dark setting. `data-theme="light"` fixes the scheme where it must not change, such as a page made for printing.
- The mobile app follows it too. Styles that use tokens come from `makeStyles` in `apps/mobile/src/lib/theme.tsx`, and other colors from `useTheme()`; read when a file loads, a token would keep the colors of one scheme.
- What a control is called for screen readers and voice control starts with the text shown on it. In the mobile app, `spoken()` puts such an `accessibilityLabel` together.

**Tests**

- Rules, permissions, the boundary between gyms, and races are tested through the API against a real database; `apps/server/src/modules/schedule.test.ts` is a good example. `startHarness`, `registerOwner` and `addStaff` in `apps/server/src/test/harness.ts` do the setting up. Accounts they make have cheap password hashes (`src/test/passwords.ts`), so make as many as a test needs.
- What people do in the apps is tested in `e2e/` against the real API. A browser error or a server error fails the test. Each test makes its own gym with `Gym.create()`.
- A bug fix comes with the test that would have caught it. Do not test the framework, and do not test the same thing twice.

## How to add…

**A module.** Put `<name>.routes.ts`, a `<name>.service.ts` if the rules are used from more than one place, and `<name>.test.ts` in `apps/server/src/modules`, and register the routes in `apps/server/src/app.ts`. Request and response schemas go to `packages/contracts/src/api.ts`, or a file of the area next to it; build that package afterwards. A schema exported from there has the name of its export in the API's OpenAPI document, so choose one that makes sense to others; end the name of a query in `Query`. Then regenerate the API client and commit the result, which CI compares:

```bash
pnpm openapi && pnpm --filter @openjim/api-client build
```

**A permission.** Add it to `packages/contracts/src/permissions.ts`, and give it to the existing default roles in a migration where that makes sense.

**A migration.** Add `apps/server/src/db/migrations/<next number>_<name>.sql` and the same tables to `db/schema.ts`. Migrations run in order of file name when the server starts, each in a transaction. Never edit one that has been released. For a new table, follow the policies and grants in `0007_messaging.sql`.

**An event.** Add its name and payload to `packages/contracts/src/events.ts` and call `emit(tx, orgId, type, payload)` in the transaction that makes the change. To react to events, add a subscriber in `apps/server/src/events/subscribers.ts`. Its name is also its queue's name, so do not rename it later.

**A timed job.** Add it to a file in `apps/server/src/jobs` and list it in `jobs/index.ts`. Look up what is due as of `now`; do not count on running on time.

**A report.** Add its figures to `METRICS` and the report to `REPORTS`, with the permission it needs, in `packages/contracts/src/reports.ts`. Write a `ReportDefinition` in `apps/server/src/modules/reports` and add it to `index.ts` there. The page, the CSV files, the dashboard and the summary email follow from that. A new kind of invoice line only needs a label in `CATEGORIES` in `revenue.ts`. Test the figures against a gym worked out by hand, as in `money.test.ts`.

**A message.** Add a template to `SYSTEM_TEMPLATES` in `apps/server/src/modules/messaging/catalogue.ts` and queue it from a subscriber or job with `messenger.enqueue` and a key made from the fact it announces. A new merge field needs a label and a sample in `packages/contracts/src/messages.ts`. A message about a child goes to a guardian, and links to the member page are left out for people without an account, without the caller doing anything. If it belongs on a phone too, add a template with `channel: 'push'` and `beside` naming the email; it goes out with it. For a notification without an email there is `messenger.push.notify`. A new kind of notification needs a switch in `packages/contracts/src/push.ts`.

**A provider** for payments, email, texts or notifications:

1. Create `providers/<payments|email|sms|push>-<name>` like the ones next to it, implementing `PaymentProvider`, `EmailProvider`, `SmsProvider` or `PushProvider` from `@openjim/provider-kit`. Read and compare the signature of a webhook with `headerOf` and `sameSignature` from there.
2. Run the matching contract suite from `@openjim/provider-kit/testing` in its tests.
3. Register it in `apps/server/src/main.ts`. `vitest.config.mts` finds its tests by itself.
4. Say in its README which checks against the real service have been done.

## Commits

Small steps, each with a subject in the imperative ("Refuse a refund larger than the payment") and a body that says why.

## License

Contributions are licensed like the rest of the project, under the [AGPL, version 3 or later](LICENSE).
