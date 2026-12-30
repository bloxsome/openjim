# Experiment: the server on SQLite

Could OpenJim use SQLite everywhere, in a file with Docker and in a Durable Object on Cloudflare, instead of PostgreSQL? This runs the server's own modules and tests on it to find out. **Nothing here is used by the server.** It is left out of the build, and the PostgreSQL code and tests are unchanged.

## Run it

```bash
pnpm --filter @openjim/server test:sqlite                                        # SQLite in a file, in Node
pnpm --filter @openjim/server test:workerd src/modules/attendance.test.ts        # a Durable Object, in Cloudflare's runtime
```

Neither needs a database server. `SQLITE_ERRORS=1` prints what went wrong behind an answer 500. Both take test files as arguments; `test:workerd` needs at least one. Many files outside the slice below fail, see "What does not work yet".

## What was found

The slice chosen beforehand is booking classes and paying for memberships: `attendance`, `plan-rules` and `billing`.

| Tests | PostgreSQL | SQLite in Node | Durable Object in workerd |
| --- | --- | --- | --- |
| Booking, waitlist, check-in (`attendance`) | 27 of 27 | 27 of 27 | 27 of 27 |
| Plan rules | 12 of 12 | 12 of 12 | 12 of 12 |
| Selling, renewing, refunding (`billing`) | 40 of 40 | 38 of 40 | 38 of 40 |
| Guarantees of SQLite (`guarantees.sqlite-test.ts`) | – | 7 of 7 | 7 of 7 |
| All of the server's tests, most of it not ported | 1032 of 1032 | 817 of 1032 | see below |

- The two that fail hold PostgreSQL's row locks by hand and look at who waits. SQLite has one writer, so there is nothing to hold or to pass over. `guarantees.sqlite-test.ts` asks for the same result instead: no money is kept for an invoice that is void.
- Of the 864 tests that ran on both, 862 had the same result in Node and in workerd. The other two come from how the test runner sends requests. What passes in one can be expected to pass in the other.
- The same was done with rows, as Cloudflare counts them, at a gym of 200 members and 4,300 bookings: booking a class writes 16, checking in 9, selling a membership by card 41. The free plan allows 100,000 a day.
- `messages.class-reminders` reads 8,600 rows each time and runs every 15 minutes, some 830,000 of the 5 million a day that are free. That grows with the gym's history, so it needs an index.

## The small interface

`engine.ts` is all that differs between the two: run a statement, run a script, do something in a transaction. `node.ts` and `durable.ts` are about 40 and 35 lines.

- A Durable Object refuses `begin` and `savepoint` and has `storage.transaction()`, which can be nested.
- It takes at most 100 kB of SQL at a time and 100 parameters a statement. `client.ts` sends longer lists as one JSON parameter.
- Transactions take turns (`Turns` in `client.ts`). That takes the place of every row lock and advisory lock. It only works because nothing asks a payment provider while it holds a transaction, and `guarantees.sqlite-test.ts` checks that for a sale. The other places that call a provider need the same check before a move.

## What is a scaffold

`core.ts` and `dialect.ts` stand in for Drizzle's PostgreSQL tables and translate hand-written SQL, so that the modules could run unchanged. **They are not meant to be kept.** A real move would give `db/schema.ts` SQLite's tables and rewrite those queries. `schema.sql` and `catalog.json` are written by `generate.ts` from a migrated PostgreSQL database; `triggers.sql` is by hand.

## What does not work yet

About three quarters of the failures are statements SQLite refuses, which are easy to find. Of the rest, some are about PostgreSQL itself, or come from SQL in the tests. The others are the ones to be careful with, because the answer is wrong and nothing complains. What has to be dealt with, of both kinds:

- **Days in a gym's time zone** (`at time zone`), in most reports, payroll and the day's sales. SQLite knows no time zones: the server has to work out the bounds, or keep the local day with the row.
- **Arithmetic with dates and intervals.** SQLite takes `'2026-01-02' - 1` as 2025.
- **`like` with an escaped `%` or `_`** finds nothing unless the query says `escape '\'`.
- **What the `openjim_app` role may not do.** PostgreSQL refuses to change a signature, a stock movement or an invoice line. SQLite has no roles, so each such table needs a trigger.
- **Rows of another gym.** Reading, changing and removing them is prevented here by rewriting the query. *Inserting* a row for another gym is not. With a database for each gym there would be no other gym in it.
- Searching JSON with `@>`, for example for whether a template is in use.

## What was not looked at

A real Cloudflare account, the web app, the job queue (pg-boss needs PostgreSQL), migrations of an existing SQLite database, moving a gym's data over from PostgreSQL, and backups.
