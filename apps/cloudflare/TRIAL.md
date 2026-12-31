# Trial in real accounts

What only a real Cloudflare account and a real database can answer. For a person or a coding agent, on a computer with a browser. No API keys: Wrangler signs in through the browser. Use made-up people only, connect no real payment account, and delete everything at the end.

The database is PlanetScale Postgres, paid through Cloudflare: its smallest single server is $5 a month, for as long as it exists. Cloudflare does not host PostgreSQL itself.

Questions to answer:

1. Does the server reach the database over an encrypted connection from Cloudflare?
2. Is Cloudflare's free plan enough, or do requests run into its limit on CPU time?
3. Is the smallest database server, with 512 MB of memory, enough?
4. What does a night cost in which nobody uses the app?

Nobody else can open the app during the trial, because Cloudflare Access asks for a login first. The order below matters: the database comes last, so there is nothing to take while the address is still open. Otherwise whoever registers first gets the gym.

## Set up

Needs Node.js 22.19 or later and pnpm. Run everything in `apps/cloudflare`, in one shell. Signing in and creating the database are for the owner of the account to do.

```bash
pnpm install && pnpm build:cloudflare
```

```bash
pnpm exec wrangler login
```

**1. Deploy without a database**, to learn the address. The app does not work yet.

```bash
pnpm exec wrangler deploy --name openjim-trial
```

```bash
export APP_URL=https://openjim-trial.example.workers.dev
```

**2. Lock it.** In the Cloudflare dashboard, open the Worker `openjim-trial`, then Settings, Domains & Routes, and enable Cloudflare Access for its `workers.dev` address. Allow only yourself. Then check that a stranger is sent to a login page at `cloudflareaccess.com`, for the API as well:

```bash
for path in / /register /v1/me; do curl -s -o /dev/null -w "%{http_code} %{redirect_url}\n" "$APP_URL$path" | cut -c1-80; done
```

Do not go on before all three are.

**3. Save the settings**, except for the database. They go straight to Cloudflare and are not kept here.

```bash
node -e '
  const { APP_URL } = process.env;
  if (!APP_URL) throw new Error("APP_URL is missing");
  const SECRETS_KEY = require("node:crypto").randomBytes(32).toString("base64");
  console.log(JSON.stringify({ NODE_ENV: "production", SECRETS_KEY, WEB_ORIGINS: APP_URL, PUBLIC_API_URL: APP_URL, PUBLIC_WEB_URL: APP_URL }));
' | pnpm exec wrangler secret bulk --name openjim-trial
```

**4. Create the database.** In the Cloudflare dashboard: Storage & databases, Postgres & MySQL (Hyperdrive), Create PlanetScale database. Choose Postgres, the smallest single node (PS-5, no replicas) and a region near you. Check the price before you confirm. Create a password for the default role under Connect.

**5. Save its address.** Wrangler asks for it, so it ends up neither on the screen nor in the shell's history:

```bash
pnpm exec wrangler secret put DATABASE_URL --name openjim-trial
```

It has to look like this:

```text
postgresql://USER:PASSWORD@HOST:5432/postgres?sslmode=verify-full
```

- Port 5432, not 6432: migrations and the job queue need a connection of their own.
- Leave out `sslrootcert=system` and `sslnegotiation=direct`. The first is read as the name of a file here.

## Check

**The connection.** Open `$APP_URL/v1/me` in the browser in which you passed the login. It has to say that you are not signed in to OpenJim, and not that something failed. The first answer takes longest, because it creates the tables. If it fails, this shows why while you ask again:

```bash
pnpm exec wrangler tail openjim-trial
```

**Register** at `$APP_URL/register`.

**CPU time.** Record it while clicking through the app: sign out and in, add a member, a class type and a class, open reports. Then stop it with Ctrl+C.

```bash
mkdir -p .wrangler && pnpm exec wrangler tail openjim-trial --format json > .wrangler/tail.json
```

Look at `outcome` (`exceededCpu` means that the plan is too small), `cpuTime` in milliseconds and `exceptions`. Signing in costs the most, because of the password.

**The database.** Look at memory, CPU and connections in PlanetScale's dashboard while you click.

**A night.** Close every tab of the app. The worker logs `worker resting` about a minute later. On the next day, look at the duration of Durable Objects in the Cloudflare dashboard and at the bill of the database.

Write the answers into the pull request, without the address of the app or anything from `.wrangler`.

## Remove

This deletes the app and the database with all that is in it. Check the names first.

```bash
pnpm exec wrangler delete openjim-trial
```

Delete the database in PlanetScale's dashboard, and check in Cloudflare's that it is no longer billed. Then delete the Access application of the trial, and the recording:

```bash
rm .wrangler/tail.json
```
