import { Pool } from "pg";
import { createApi } from "./api.js";
import { parseConfig } from "./config.js";
import { createPublicBaseClient, pollOnce } from "./indexer.js";
import { PgRepository } from "./repository.js";
import { formatError, pollDelayMs, withRetry } from "./retry.js";

const config = parseConfig();
if (config.startBlock === 0n) {
  // Legal for local/fork chains, a multi-hour backfill from genesis on
  // Base: warn loudly instead of silently burning RPC quota.
  console.warn("START_BLOCK=0: indexing from genesis; on Base set START_BLOCK to the contract deployment block");
}

const pool = new Pool({
  connectionString: config.databaseUrl,
  max: config.pgPoolMax,
  connectionTimeoutMillis: 10_000,
  idleTimeoutMillis: 30_000,
});
// An idle-client error (database restart, network drop) is emitted on the
// pool; without a listener it would crash the process.
pool.on("error", (error) => {
  console.error("postgres pool error", formatError(error));
});
const repo = new PgRepository(pool);
// Serverless Postgres may need a wake-up on first connect; retry the
// migration instead of crash-looping (fatal for a one-shot cron run).
await withRetry(() => repo.migrate(), {
  onRetry: (error, attempt) => console.error(`database migrate attempt ${attempt} failed, retrying`, formatError(error)),
});

const client = createPublicBaseClient(config.rpcUrl);

if (config.runOnce) {
  // Scheduled-job mode for free hosts: index to head once, then exit.
  // Cursors in Postgres make every run resumable and idempotent, so a
  // missed or overlapping schedule only delays freshness, never corrupts.
  try {
    const head = await pollOnce(repo, client, config);
    const cursor = await repo.getCursor();
    console.log(`pluco-indexer run-once complete: head ${head}, lastIndexedBlock ${cursor ?? "none"}`);
  } finally {
    await pool.end();
  }
  process.exit(0);
}

const api = createApi(repo, { corsOrigin: config.corsOrigin, rateLimitPerMinute: config.apiRateLimitPerMinute });
api.on("error", (error) => {
  // A listen failure (port taken) must fail the process so the host
  // restarts/alerts, not leave a poller running with no API.
  console.error("api server error", formatError(error));
  process.exit(1);
});
api.listen(config.port, () => {
  console.log(
    `pluco-indexer api listening on :${config.port} ` +
      `(storefront ${config.storefrontAddress}` +
      `${config.marketplaceAddress ? `, marketplace ${config.marketplaceAddress}` : ", marketplace not configured"}` +
      `${config.registryAddress ? `, registry ${config.registryAddress}` : ""}` +
      `${config.factoryAddress ? `, factory ${config.factoryAddress}` : ""}` +
      `${config.attestationAddress ? `, attestation ${config.attestationAddress}` : ""}` +
      `${config.collectionAddresses?.length ? `, ${config.collectionAddresses.length} configured collection(s)` : ""})`,
  );
});

let running = true;
let wake: (() => void) | null = null;
const shutdown = () => {
  if (!running) {
    // Second signal: the operator is done waiting for a long backfill
    // chunk to finish. Cursors are resumable, so exiting is safe.
    console.error("second shutdown signal, exiting now");
    process.exit(1);
  }
  running = false;
  wake?.();
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

let failures = 0;
while (running) {
  try {
    await pollOnce(repo, client, config);
    failures = 0;
  } catch (error) {
    failures += 1;
    console.error("indexer poll failed", formatError(error));
  }
  if (!running) break;
  // Back off exponentially while polls keep failing (RPC/DB outage), but
  // never faster than POLL_MS: a long free-tier interval exists to let
  // serverless Postgres scale to zero (see pollDelayMs).
  const delay = pollDelayMs(config.pollMs, failures);
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, delay);
    wake = () => {
      clearTimeout(timer);
      resolve();
    };
  });
  wake = null;
}

// Poll loop has stopped (no in-flight poll): close the API, then the pool.
await new Promise<void>((resolve) => {
  api.close(() => resolve());
  api.closeAllConnections();
});
await pool.end();
