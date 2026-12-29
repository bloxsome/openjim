# Running OpenJim yourself

This is about an installation made with `docker compose up --build`, as in the [README](../README.md#run-it). Run the commands in the directory that holds `docker-compose.yml`. Settings go into a file named `.env` there; [.env.example](../.env.example) describes them. After changing it, run `docker compose up -d`.

## Before others use it

**Database password.** Set `POSTGRES_PASSWORD` before the first start, to letters and digits only, for example from `openssl rand -hex 24`. It becomes part of an address, so characters such as `/` and `#` stop the server with `Invalid URL`.

The setting only counts when the database is created. To change the password later, change it in the database, then put the same one into `.env` and run `docker compose up -d`:

```bash
docker compose exec postgres psql -U openjim -c "alter user openjim password 'the-new-password'"
```

**Key for provider accounts.** Set `SECRETS_KEY` to the output of `openssl rand -base64 32`. It encrypts the payment, email and SMS keys that gyms enter.

**HTTPS.** Browsers accept the sign-in cookie, and let the kiosk use the camera, only over HTTPS or on `localhost`. Put a reverse proxy that handles certificates in front of the web app. The API needs no address of its own: the web app passes `/v1` on to it. With [Caddy](https://caddyserver.com) on the same machine, the whole configuration is:

```
gym.example.com {
  reverse_proxy localhost:3000
}
```

In `.env`:

```
WEB_ORIGINS=https://gym.example.com
PUBLIC_API_URL=https://gym.example.com
TRUST_PROXY=2
```

`TRUST_PROXY` is the number of proxies between callers and the API. The web app is one and yours is the second. Limits on sign-in attempts go by the caller's address: with a number too low all callers share one limit, and with one too high they can make addresses up.

For the same reason nobody should get past your proxy, but Docker opens port 3000 to the network, often in spite of a firewall on the machine. Close it with a file named `docker-compose.override.yml` next to `docker-compose.yml` (needs Docker Compose 2.24.4 or later):

```yaml
services:
  web:
    ports: !override
      - "127.0.0.1:3000:3000"
```

## Back up

Two things belong in a backup:

1. **The database.** This can run while people use OpenJim:

   ```bash
   docker compose exec -T postgres pg_dump -U openjim -Fc openjim > openjim.dump
   ```

2. **`.env`**, because of `SECRETS_KEY`. Without the key that was in use, the stored provider keys cannot be read, and every gym has to enter its own again.

Keep both on another machine, and apart from each other if you can: together they give access to the gyms' payment accounts. The dump holds personal data.

`docker compose down` keeps the database. `docker compose down -v` deletes it.

## Restore

**This replaces everything in the database.** On a new machine, get the same version of OpenJim as the backup's or a later one, and put `.env` back first. With `openjim.dump` in the current directory:

1. Stop everything but the database:

   ```bash
   docker compose stop server web
   docker compose up -d --wait postgres
   ```

2. Create the role `openjim_app`. The server switches to it so that one gym cannot read another's data. It belongs to the whole PostgreSQL server and so is not in the dump, and without it the access rules cannot be restored. If the answer is that it already exists, go on.

   ```bash
   docker compose exec -T postgres createuser -U openjim --no-login openjim_app
   ```

3. Replace the database. The last command restores all or nothing:

   ```bash
   docker compose exec -T postgres dropdb -U openjim --if-exists --force openjim
   docker compose exec -T postgres createdb -U openjim openjim
   docker compose exec -T postgres pg_restore -U openjim -d openjim --exit-on-error --single-transaction < openjim.dump
   ```

4. Start again, and sign in to check:

   ```bash
   docker compose up --build -d
   ```

**Payments made after the backup.** The server continues where the backup left off, and what was due since then is charged soon after it starts. For renewals, hold fees and appointments of a series it first asks the payment provider whether that was already paid, and then takes over that payment. That works only if the same payment account is connected. It does not work for payments made by a version from before 25 December 2026, nor for a membership whose billing date moved after the backup, for example by a hold: look through your provider for payments later than the backup, and refund double ones. What people bought after the backup is missing, though it was paid for, so back up every day at least. To look around before anything is charged or sent, add this to `docker-compose.override.yml` for the first start, and take it out again afterwards:

```yaml
services:
  server:
    environment:
      ROLE: api
```

Try a restore on another machine before you need one. Leave this setting in there, so that the copy charges and writes to nobody by itself.

**Accounts deleted after the backup** are back, with everything that was erased. Those people have to delete them again: tell them, or keep a list outside the database of who left since the last backup.

**Messages.** Email and texts that were waiting when the backup was made are sent, a second time if they had gone out since. Resend recognizes those it got within the last day. Notifications in the app that were due more than 12 hours before the start are left out. A phone whose owner signed out after the backup gets their notifications again, until somebody signs in on it. What people wrote to the gym after the backup is missing from the inbox.

**With a PostgreSQL server of your own**, whose user is not a superuser, create the role as that user in step 2, with `create role openjim_app nologin` and `grant openjim_app to <user>`. The user needs the right to create roles. Add `--no-owner` to `pg_restore`.

## Upgrade

The server changes the database by itself when a new version starts, and there is no way back other than a backup.

1. Make a backup, and note the version you run: `git rev-parse HEAD`.
2. Get the new version and start it:

   ```bash
   git pull
   docker compose up --build -d
   ```

3. Check that `docker compose logs server` shows no error, and sign in.

To go back, check out the version you noted and restore the backup from before the upgrade. The older version does not work reliably with the newer database.

## Without Docker

Set `NODE_ENV=production` for the server. Without it, it runs as for development, with a payment provider that only pretends to charge.
