import { Pool } from "pg";
import { createApi } from "./api.js";
import { parseConfig } from "./config.js";
import { createPublicBaseClient, pollOnce } from "./indexer.js";
import { PgRepository } from "./repository.js";

const config = parseConfig();

const pool = new Pool({ connectionString: config.databaseUrl });
const repo = new PgRepository(pool);
await repo.migrate();

const client = createPublicBaseClient(config.rpcUrl);
const api = createApi(repo);
api.listen(config.port, () => {
  console.log(
    `pluco-indexer api listening on :${config.port} ` +
      `(storefront ${config.storefrontAddress}` +
      `${config.marketplaceAddress ? `, marketplace ${config.marketplaceAddress}` : ", marketplace not configured"}` +
      `${config.registryAddress ? `, registry ${config.registryAddress}` : ""}` +
      `${config.factoryAddress ? `, factory ${config.factoryAddress}` : ""}` +
      `${config.collectionAddresses?.length ? `, ${config.collectionAddresses.length} configured collection(s)` : ""})`,
  );
});

let running = true;
const shutdown = () => {
  running = false;
  api.close();
  void pool.end();
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

while (running) {
  try {
    await pollOnce(repo, client, config);
  } catch (error) {
    console.error("indexer poll failed", error);
  }
  await new Promise((resolve) => setTimeout(resolve, config.pollMs));
}
