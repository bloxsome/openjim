# Trial in real accounts

What only a real Cloudflare and a real Neon account can answer. For a person or a coding agent, on a computer with a browser. No API keys: both tools sign in through the browser. Use made-up people only, and delete everything at the end.

Questions to answer:

1. Does the server reach the database over an encrypted connection from Cloudflare?
2. Is Cloudflare's free plan enough, or do requests run into its limit on CPU time?
3. How long is the database awake in a night in which nobody uses the app? On paper it is about 10 minutes an hour.

## Set up

Needs Node.js 22.19 or later and pnpm. Run everything in `apps/cloudflare`, in one shell. Signing in opens the browser and is for the owner of the accounts to do.

```bash
pnpm install && pnpm build:cloudflare
```

```bash
pnpm exec wrangler login && pnpm exec wrangler whoami
```

```bash
npx neonctl@latest login
```

Create the database near the people who use it (`neonctl projects create --help` lists the regions). `--no-secrets` keeps the password off the screen. Note the project's id.

```bash
npx neonctl@latest projects create --name openjim-trial --region-id aws-us-east-1 --no-secrets
```

Deploy once to learn the address. The app does not work yet. A new Cloudflare account is asked to choose its workers.dev name first.

```bash
pnpm exec wrangler deploy --name openjim-trial
```

Put the project's id and the address, without a slash at the end, in here:

```bash
export NEON_PROJECT_ID=the-id APP_URL=https://openjim-trial.example.workers.dev
```

Write the settings to a file that git ignores. It holds the database password and the key that encrypts provider accounts: do not print it. The address must not be the pooled one, because migrations hold a lock for as long as they are connected.

```bash
mkdir -p .wrangler && (umask 077; DATABASE_URL="$(npx neonctl@latest connection-string --project-id "$NEON_PROJECT_ID" --ssl verify-full)" node -e '
  const { DATABASE_URL, APP_URL } = process.env;
  if (!DATABASE_URL || !APP_URL) throw new Error("DATABASE_URL or APP_URL is missing");
  const SECRETS_KEY = require("node:crypto").randomBytes(32).toString("base64");
  console.log(JSON.stringify({ NODE_ENV: "production", DATABASE_URL, SECRETS_KEY, WEB_ORIGINS: APP_URL, PUBLIC_API_URL: APP_URL, PUBLIC_WEB_URL: APP_URL }));
' > .wrangler/trial.json)
```

```bash
pnpm exec wrangler deploy --name openjim-trial --secrets-file .wrangler/trial.json
```

## Check

**The connection.** This has to answer 401 and not 500 or 503. The first answer takes longest, because it creates the tables.

```bash
curl -s -w '\n%{http_code} after %{time_total} s\n' "$APP_URL/v1/me"
```

If it fails, `pnpm exec wrangler tail openjim-trial` shows why while you ask again.

**Register at once.** Open `$APP_URL/register`. Whoever comes first gets the gym, and the address is public.

**CPU time.** Record it while clicking through the app: sign out and in, add a member, a class type and a class, open reports. Then stop it with Ctrl+C.

```bash
pnpm exec wrangler tail openjim-trial --format json > .wrangler/tail.json
```

Look at `outcome` (`exceededCpu` means that the plan is too small), `cpuTime` in milliseconds and `exceptions`. Signing in costs the most, because of the password.

**Sleep.** Close every tab of the app. The worker logs `worker resting` about a minute later, and Neon suspends the database about five minutes after that. Then write down the time and the project's `active_time_seconds` and `compute_time_seconds`, and again after a night. Reading them does not wake the database; `neonctl psql` does.

```bash
date; npx neonctl@latest projects get "$NEON_PROJECT_ID" --output json
```

Neon can take a while to update these numbers. Its console shows when the database was awake.

Write the answers to the three questions into the pull request, without the address of the app, the project's id or anything from `.wrangler`.

## Remove

This deletes the app and the database with all that is in it. Check the names first.

```bash
pnpm exec wrangler delete openjim-trial
```

```bash
npx neonctl@latest projects delete "$NEON_PROJECT_ID"
```

```bash
rm .wrangler/trial.json .wrangler/tail.json
```
