# OpenJim

OpenJim is open-source gym management software that you host yourself. It handles memberships, billing, class scheduling, check-in and workouts, with a web app for staff and a mobile app for members and staff.

**OpenJim has not been proven in a real gym yet.** The Stripe, Square, Resend, Twilio and Expo integrations have only been tested against models of those services, and the mobile app has not been run on a phone. Read the [known gaps](#known-gaps) before you rely on it.

## Run it

Requires Docker.

```bash
docker compose up --build
```

Open http://localhost:3000, choose **Set up your gym**, and create an account. Do so before others can reach the server: whoever comes first gets it, and after that nobody can set up another gym unless you set `REGISTRATION=open`.

To take payments, send email and texts, or put an enquiry form on your website, follow the [setup guide](docs/setup.md).

## What is built

- **Members.** Profiles, family accounts, waivers and online sign-up. People delete their account themselves, on the web and in the app.
- **Billing.** Recurring memberships, class packs, drop-ins, holds, plan changes, refunds, sales tax and retries of failed payments. Cards go through Stripe or Square.
- **Classes and appointments.** Recurring schedules, booking, waitlists and personal training.
- **Coaches.** Availability, time off, cover requests, and hours and pay.
- **Check-in.** At the front desk, on a tablet kiosk or from a member's phone, with codes, cards or key tags.
- **Workouts.** Programming, results, leaderboards, rep maxes and a gym screen.
- **Shop.** Products, stock, a till and returns.
- **Leads.** A pipeline, an enquiry form for your website and free trials.
- **Messages.** Receipts, reminders, broadcasts and automations by email and text, notifications in the app, and an inbox for what members text, email or write in the app.
- **Reports.** Revenue, members, attendance and sales, with CSV export.

### Known gaps

- Stripe, Square, Resend, Twilio and Expo have never been run against the real services. Work through the test checklist in each provider's README under [providers](providers) first.
- The mobile app has only been run as a web build.
- Notifications in the app need a build of it that you publish yourself, and have not been tried on a phone.
- The kiosk does not check people in while it is offline.

The [full list](docs/known-gaps.md) covers smaller limits in each area.

Before a gym relies on it, read [Running OpenJim yourself](docs/self-hosting.md): passwords and keys, HTTPS, backups, restores and upgrades.

## Develop

Requires Node.js 22.13+, pnpm 10 and PostgreSQL 16 (or `pnpm db:up` to start one in Docker).

```bash
pnpm install
```

```bash
cp .env.example .env
```

```bash
pnpm build
```

Start the API and worker (reads `.env`, and applies database migrations on start):

```bash
pnpm --filter @openjim/server dev
```

Start the web app on http://localhost:3000:

```bash
pnpm --filter @openjim/web dev
```

Start the mobile app (Expo). On a real phone, set `EXPO_PUBLIC_API_URL` to your machine's LAN address:

```bash
pnpm --filter @openjim/mobile dev
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for the repository layout, tests and conventions, and [the architecture document](docs/architecture.md) for the design and build order. The API's OpenAPI document is at http://localhost:4000/v1/openapi.json.

## License

OpenJim is free software under the [GNU Affero General Public License](LICENSE), version 3 or, at your option, any later version. You may use, change and share it. If you pass on a changed version, or let people use one over a network, you must offer those people its source under the same license. The apps have a "Source code" link for this: set `SOURCE_URL` on the server to where your version is.
