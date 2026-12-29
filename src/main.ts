import { Pool } from "pg";
import { createApi } from "./api.js";
import { createPublicBaseClient, pollOnce } from "./indexer.js";
import { PgRepository } from "./repository.js";

const config = {
  rpcUrl: process.env.BASE_RPC_URL ?? "https://mainnet.base.org",
  storefrontAddress: (process.env.STOREFRONT_ADDRESS ?? "") as `0x${string}`,
  startBlock: BigInt(process.env.START_BLOCK ?? "0"),
  chunkSize: BigInt(process.env.CHUNK_SIZE ?? "2000"),
  port: Number(process.env.PORT ?? 8787),
  pollMs: Number(process.env.POLL_MS ?? 4000),
};

if (!config.storefrontAddress || config.storefrontAddress.length !== 42) {
  throw new Error("STOREFRONT_ADDRESS is required");
}
if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL is required");
}

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const repo = new PgRepository(pool);
await repo.migrate();

const client = createPublicBaseClient(config.rpcUrl);
const api = createApi(repo);
api.listen(config.port, () => {
  console.log(`pluco-indexer api listening on :${config.port}`);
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
