import { Pool } from "pg";
import { createApi } from "./api.js";
import { parseConfig } from "./config.js";
import { createPublicBaseClient, pollOnce } from "./indexer.js";
import { PgRepository } from "./repository.js";

const config = parseConfig();

const pool = new Pool({
  connectionString: config.databaseUrl,
  max: 10,
  connectionTimeoutMillis: 10_000,
  idleTimeoutMillis: 30_000,
});
// An idle-client error (database restart, network drop) is emitted on the
// pool; without a listener it would crash the process.
pool.on("error", (error) => {
  console.error("postgres pool error", error);
});
const repo = new PgRepository(pool);
await repo.migrate();

const client = createPublicBaseClient(config.rpcUrl);
const api = createApi(repo);
api.on("error", (error) => {
  console.error("api server error", error);
  process.exitCode = 1;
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
  if (!running) return;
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
    console.error("indexer poll failed", error);
  }
  if (!running) break;
  // Back off exponentially while polls keep failing (RPC/DB outage) instead
  // of hammering the failing dependency every POLL_MS; cap at 60s.
  const delay = failures === 0 ? config.pollMs : Math.min(config.pollMs * 2 ** failures, 60_000);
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
