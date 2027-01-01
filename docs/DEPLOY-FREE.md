# Free deployment (no card, no trial)

This indexer is a long-running Node poller plus a read API backed by
Postgres. It can run genuinely free, but not on every free tier, and not
with its local defaults. This page is the honest architecture and the
exact setup. Limits below were checked against provider pages in
December 2026; re-verify at signup, and never enter a card for this.

## Blockers before any deploy

1. **Contract addresses.** `STOREFRONT_ADDRESS` is required and the zero
   address is rejected. The unified pluco-core contracts must be deployed
   on Base first; until then there is nothing real to index. Set the
   optional marketplace/registry/factory/attestation addresses from the
   same deployment, and `START_BLOCK` to the deployment block (see
   below).
2. **Account sign-ins.** Creating the database and the host requires
   signing in to those providers. Nothing in this repo can do that, and
   no credential or connection string belongs in the repo, an issue, or
   chat — only in the host's secret/environment settings.

## Why not Cloudflare Workers / D1

The pluco web app runs on Workers, but this service does not fit Workers
Free (https://developers.cloudflare.com/workers/platform/limits):

- **10 ms CPU per invocation** (HTTP and Cron). Decoding ABI logs and
  applying them exceeds this as soon as there is real activity; the
  invocation dies mid-chunk and every retry hits the same chunk.
- **50 subrequests per invocation.** One poll is several `getLogs` calls
  plus a database query per applied log.
- It speaks Postgres over TCP (`pg`, advisory-lock migration,
  Postgres-specific SQL). Hyperdrive can proxy Postgres to a Worker, but
  the CPU/subrequest caps still apply. D1 is SQLite and would mean
  rewriting the repository layer, not configuring it.

Do not fake this with a Worker that only sometimes indexes.

## Recommended free architecture

**Database: Neon Free Postgres** (https://neon.com/pricing) — permanent
free plan, no card, 1 GB storage per project, 100 CU-hours of compute
per month, 5 GB egress, compute scales to zero after 5 idle minutes and
wakes on the next query. Data is plain Postgres, so `pg_dump` moves it
anywhere later.

**Compute: the Docker image in this repo**, on any genuinely free,
no-card container host, in one of two modes:

- **Scheduled job (preferred):** `RUN_ONCE=1` every 15 minutes. Each run
  migrates (with wake-up retries), indexes to head, logs
  `run-once complete`, and exits. Cursors live in Postgres, so missed or
  overlapping runs only delay freshness.
- **Serve mode:** default mode (API + poll loop) on a sleep-when-idle
  free host, woken by traffic or an external ping to `/health`. While
  awake it indexes; while asleep the cursor simply waits.

The read API needs serve mode somewhere reachable if browsers call it
directly (CORS is on by default; set `CORS_ORIGIN` to the site origin to
restrict it). A scheduled-job-only deployment indexes fine but serves no
API.

### The cadence math that keeps it free

Neon Free gives 100 CU-hours/month and the smallest compute is 0.25 CU,
so a database kept awake 24/7 burns about 182 CU-hours and is suspended
mid-month. Polling every few seconds (the local `POLL_MS=4000` default)
does exactly that. Instead:

- Run every **15 minutes**: each run wakes compute, which then idles
  back to zero after 5 minutes — roughly a third of the month awake,
  about 60 CU-hours, inside the allowance with headroom for API reads.
- Every 5 minutes or faster keeps compute awake permanently and does
  **not** fit. In serve mode set `POLL_MS=900000` for the same reason.
- API reads also wake compute; heavy read traffic eats the same budget.
  Watch usage in the Neon dashboard for the first month.

Freshness is therefore about 15 minutes, not real-time. That is the
real free-tier trade; anything faster needs a paid database or host.

## Production environment

| Variable | Value |
| --- | --- |
| `DATABASE_URL` | Neon connection string with `sslmode=verify-full` (secret; host env only) |
| `STOREFRONT_ADDRESS` | deployed PlucoStorefront address |
| `MARKETPLACE_ADDRESS` / `REGISTRY_ADDRESS` / `FACTORY_ADDRESS` / `ATTESTATION_ADDRESS` | deployed addresses, when available |
| `START_BLOCK` | deployment block of the earliest contract — **never 0 on Base**, or the first run backfills tens of millions of empty blocks |
| `CONFIRMATIONS` | `12` (reorg safety) |
| `RUN_ONCE` | `1` for scheduled-job mode, unset/`0` for serve mode |
| `POLL_MS` | `900000` in serve mode on free Postgres (see cadence math) |
| `PG_POOL_MAX` | `5` |
| `CORS_ORIGIN` | the pluco site origin, or `*` |
| `API_RATE_LIMIT_PER_MIN` | default `600` (per IP; protects the free database from read floods) |
| `PORT` | whatever the host assigns (serve mode) |
| `BASE_RPC_URL` | default public Base RPC, or a free-tier RPC URL if rate limits bite |
| `CHUNK_SIZE` | default `2000`; raise only if the RPC allows larger `getLogs` ranges |

## Setup steps

1. Deploy the unified pluco-core contracts on Base; note every address
   and the deployment block.
2. Create a Neon project on the Free plan (no card). Copy the pooled or
   direct connection string into the host's secret settings as
   `DATABASE_URL`, with `sslmode=verify-full`.
3. Create the container service/job from this repo's `Dockerfile` on a
   free no-card host. Set the environment table above as secrets/env.
4. Schedule `RUN_ONCE=1` every 15 minutes, or run serve mode with
   `POLL_MS=900000` plus a 15-minute external ping to `/health`.
5. Verify: job logs show `run-once complete` with an advancing
   `lastIndexedBlock`, or `GET /health` returns `ok: true` with a cursor
   near Base head minus `CONFIRMATIONS`. Check Neon usage after a day
   and confirm the burn rate fits 100 CU-hours/month.

## When free stops fitting

Storage over 1 GB, compute over 100 CU-hours/month, or a need for
real-time freshness means paying for Postgres/hosting or self-hosting
the same Docker image and Postgres elsewhere. Nothing here locks the
data in: it is one Postgres database and one container.
