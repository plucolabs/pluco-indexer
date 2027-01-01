import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config.js";
import { applyLog } from "../src/handlers.js";
import { pollOnce } from "../src/indexer.js";
import { InMemoryRepository } from "../src/repository.js";
import { createApi } from "../src/api.js";

const STOREFRONT = "0x0000000000000000000000000000000000000001" as const;
const MARKETPLACE = "0x0000000000000000000000000000000000000002" as const;
const REGISTRY = "0x0000000000000000000000000000000000000003" as const;
const FACTORY = "0x0000000000000000000000000000000000000004" as const;
const COLLECTION = "0x00000000000000000000000000000000000000aa" as const;
const COLLECTION2 = "0x00000000000000000000000000000000000000bb" as const;
const ALICE = "0x00000000000000000000000000000000000000a1";
const BOB = "0x00000000000000000000000000000000000000b2";
const ZERO = "0x0000000000000000000000000000000000000000";

type Log = Record<string, unknown>;

function transferLog(collection: string, from: string, to: string, tokenId: bigint, block: bigint, tx: string, logIndex = 0): Log {
  return {
    eventName: "Transfer",
    args: { from, to, tokenId },
    blockNumber: block,
    transactionHash: tx,
    logIndex,
    address: collection,
  };
}

describe("collection Transfer watching", () => {
  it("discovers via registry, backfills transfers, and secondary sales rewrite owner", async () => {
    const repo = new InMemoryRepository();
    const calls: Array<{ address: unknown; fromBlock: bigint; toBlock: bigint }> = [];
    const client = {
      getBlockNumber: async () => 20n,
      getLogs: async (params: { address: unknown; fromBlock: bigint; toBlock: bigint }) => {
        calls.push(params);
        if (params.address === REGISTRY) {
          return params.fromBlock <= 12n && 12n <= params.toBlock
            ? [{
                eventName: "CollectionRegistered",
                args: { collection: COLLECTION, artist: ALICE, name: "Sovereigns", category: "art" },
                blockNumber: 12n, transactionHash: "0xreg", logIndex: 0, address: REGISTRY,
              }]
            : [];
        }
        if (params.address === COLLECTION) {
          const all = [
            transferLog(COLLECTION, ZERO, ALICE, 1n, 11n, "0xm1"),
            transferLog(COLLECTION, ALICE, BOB, 1n, 15n, "0xsale"), // secondary sale
            transferLog(COLLECTION, ZERO, ALICE, 2n, 16n, "0xm2"),
          ];
          return all.filter((l) => (l.blockNumber as bigint) >= params.fromBlock && (l.blockNumber as bigint) <= params.toBlock);
        }
        return [];
      },
    } as never;

    await pollOnce(repo, client, {
      rpcUrl: "http://127.0.0.1:8545",
      storefrontAddress: STOREFRONT,
      registryAddress: REGISTRY,
      startBlock: 10n,
      chunkSize: 100n,
    });

    const collections = await repo.getCollections();
    expect(collections).toHaveLength(1);
    expect(collections[0]).toMatchObject({ address: COLLECTION, name: "Sovereigns", creator: ALICE, source: "registry", lastIndexedBlock: "20" });
    // Owner after secondary sale is BOB, not the minter.
    expect((await repo.getCollectionToken(COLLECTION, "1"))?.owner).toBe(BOB);
    expect((await repo.getCollectionToken(COLLECTION, "2"))?.owner).toBe(ALICE);
    expect(repo.collectionTransfers).toHaveLength(3);

    // Resumable: next poll does not refetch collection ranges already indexed.
    calls.length = 0;
    await pollOnce(repo, client, {
      rpcUrl: "http://127.0.0.1:8545",
      storefrontAddress: STOREFRONT,
      registryAddress: REGISTRY,
      startBlock: 10n,
      chunkSize: 100n,
    }, 20n);
    expect(calls.filter((c) => c.address === COLLECTION)).toEqual([]);
    expect(repo.collectionTransfers).toHaveLength(3);
  });

  it("discovers via factory (from creation block) and marketplace listing (from START_BLOCK)", async () => {
    const repo = new InMemoryRepository();
    let batched: unknown = null;
    const client = {
      getBlockNumber: async () => 10n,
      getLogs: async (params: { address: unknown; fromBlock: bigint; toBlock: bigint }) => {
        if (params.address === FACTORY) {
          return [{
            eventName: "CollectionCreated",
            args: { collection: COLLECTION, creator: ALICE, name: "A", symbol: "A" },
            blockNumber: 6n, transactionHash: "0xf", logIndex: 0, address: FACTORY,
          }];
        }
        if (params.address === MARKETPLACE) {
          return [{
            eventName: "Listed",
            args: { listingId: 1n, collection: COLLECTION2, tokenId: 7n, seller: ALICE, price: 10n, paymentToken: ZERO },
            blockNumber: 7n, transactionHash: "0xl", logIndex: 0, address: MARKETPLACE,
          }];
        }
        if (params.address === COLLECTION) {
          batched = params.fromBlock;
          return [transferLog(COLLECTION, ZERO, ALICE, 1n, 6n, "0xa")];
        }
        if (params.address === COLLECTION2) {
          return [transferLog(COLLECTION2, ALICE, BOB, 7n, 9n, "0xb")];
        }
        return [];
      },
    } as never;

    await pollOnce(repo, client, {
      rpcUrl: "http://127.0.0.1:8545",
      storefrontAddress: STOREFRONT,
      marketplaceAddress: MARKETPLACE,
      factoryAddress: FACTORY,
      startBlock: 5n,
      chunkSize: 100n,
    });

    expect(batched).toBe(6n); // factory collection scanned from its creation block, not START_BLOCK 5
    expect((await repo.getCollections()).map((c) => c.source).sort()).toEqual(["factory", "marketplace"]);
    expect((await repo.getCollectionToken(COLLECTION2, "7"))?.owner).toBe(BOB);
  });

  it("watches config collections and tracks status changes", async () => {
    const repo = new InMemoryRepository();
    const client = {
      getBlockNumber: async () => 8n,
      getLogs: async (params: { address: unknown }) => {
        if (params.address === REGISTRY) {
          return [{
            eventName: "CollectionStatusChanged",
            args: { collection: COLLECTION, active: false },
            blockNumber: 7n, transactionHash: "0xs", logIndex: 0, address: REGISTRY,
          }];
        }
        if (params.address === COLLECTION) return [transferLog(COLLECTION, ZERO, ALICE, 3n, 6n, "0xc")];
        return [];
      },
    } as never;
    await pollOnce(repo, client, {
      rpcUrl: "http://127.0.0.1:8545",
      storefrontAddress: STOREFRONT,
      registryAddress: REGISTRY,
      collectionAddresses: [COLLECTION],
      startBlock: 5n,
      chunkSize: 100n,
    });
    const [collection] = await repo.getCollections();
    expect(collection.source).toBe("registry"); // first discovery wins; config seeding is a no-op after
    expect(collection.active).toBe(false);
    expect((await repo.getCollectionToken(COLLECTION, "3"))?.owner).toBe(ALICE);
  });

  it("owner updates are chain-order guarded and reorg removals revert", async () => {
    const repo = new InMemoryRepository();
    const log = (from: string, to: string, block: bigint, tx: string, removed = false) => ({
      eventName: "Transfer",
      args: { from, to, tokenId: 1n },
      blockNumber: block,
      transactionHash: tx,
      logIndex: 0,
      source: "collection" as const,
      address: COLLECTION,
      removed,
    });
    await applyLog(repo, log(ZERO, ALICE, 10n, "0x1"));
    await applyLog(repo, log(ALICE, BOB, 12n, "0x2"));
    // Older replay must not overwrite the newer owner.
    await applyLog(repo, log(ZERO, ALICE, 10n, "0x1b"));
    expect((await repo.getCollectionToken(COLLECTION, "1"))?.owner).toBe(BOB);
    // Reorg removes the secondary transfer: owner reverts to ALICE.
    await applyLog(repo, log(ALICE, BOB, 12n, "0x2", true));
    expect((await repo.getCollectionToken(COLLECTION, "1"))?.owner).toBe(ALICE);
    // Removing the mint too deletes the token row.
    await applyLog(repo, log(ZERO, ALICE, 10n, "0x1", true));
    await applyLog(repo, log(ZERO, ALICE, 10n, "0x1b", true));
    expect(await repo.getCollectionToken(COLLECTION, "1")).toBeNull();
  });

  it("halves oversized ranges and retries rate limits", async () => {
    const repo = new InMemoryRepository();
    let rateLimited = 0;
    const client = {
      getBlockNumber: async () => 100n,
      getLogs: async (params: { address: unknown; fromBlock: bigint; toBlock: bigint }) => {
        if (params.address === COLLECTION) {
          if (params.toBlock - params.fromBlock > 9n) throw new Error("block range too large");
          if (rateLimited < 2) {
            rateLimited += 1;
            throw new Error("429 rate limit");
          }
          return params.fromBlock <= 50n && 50n <= params.toBlock
            ? [transferLog(COLLECTION, ZERO, ALICE, 1n, 50n, "0xr")]
            : [];
        }
        return [];
      },
    } as never;
    await pollOnce(repo, client, {
      rpcUrl: "http://127.0.0.1:8545",
      storefrontAddress: STOREFRONT,
      collectionAddresses: [COLLECTION],
      startBlock: 0n,
      chunkSize: 100n,
      retryDelayMs: 1,
    });
    expect((await repo.getCollectionToken(COLLECTION, "1"))?.owner).toBe(ALICE);
    expect((await repo.getCollections())[0].lastIndexedBlock).toBe("100");
  });

  it("confirmations keep indexing behind head", async () => {
    const repo = new InMemoryRepository();
    const client = {
      getBlockNumber: async () => 20n,
      getLogs: async (params: { address: unknown }) =>
        params.address === COLLECTION ? [transferLog(COLLECTION, ZERO, ALICE, 1n, 15n, "0xk")] : [],
    } as never;
    const head = await pollOnce(repo, client, {
      rpcUrl: "http://127.0.0.1:8545",
      storefrontAddress: STOREFRONT,
      collectionAddresses: [COLLECTION],
      startBlock: 10n,
      chunkSize: 100n,
      confirmations: 5n,
    });
    expect(head).toBe(15n);
    expect(await repo.getCursor()).toBe(15n);
    expect((await repo.getCollections())[0].lastIndexedBlock).toBe("15");
  });

  it("parses collection config and serves collection API", async () => {
    const config = parseConfig({
      DATABASE_URL: "postgres://x",
      STOREFRONT_ADDRESS: STOREFRONT,
      REGISTRY_ADDRESS: REGISTRY,
      FACTORY_ADDRESS: FACTORY,
      COLLECTION_ADDRESSES: `${COLLECTION}, ${COLLECTION2}`,
      CONFIRMATIONS: "12",
    });
    expect(config.registryAddress).toBe(REGISTRY);
    expect(config.collectionAddresses).toEqual([COLLECTION, COLLECTION2]);
    expect(config.confirmations).toBe(12n);
    expect(() => parseConfig({
      DATABASE_URL: "postgres://x", STOREFRONT_ADDRESS: STOREFRONT, COLLECTION_ADDRESSES: "nope",
    })).toThrow(/COLLECTION_ADDRESSES/);

    const repo = new InMemoryRepository();
    await repo.recordCollectionTransfer({
      collection: COLLECTION, tokenId: "1", from: ZERO, to: BOB,
      blockNumber: "9", txHash: "0xt", logIndex: 0,
    });
    const server = createApi(repo);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no port");
    const base = `http://127.0.0.1:${address.port}`;
    expect((await (await fetch(`${base}/collections`)).json())).toHaveLength(1);
    const token = await (await fetch(`${base}/collections/${COLLECTION}/tokens/1`)).json();
    expect(token.owner).toBe(BOB);
    expect((await fetch(`${base}/collections/${COLLECTION}/tokens/99`)).status).toBe(404);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
});
