import { describe, expect, it } from "vitest";
import { applyLog } from "../src/handlers.js";
import { COLLECTION_EVENTS, pollOnce } from "../src/indexer.js";
import { InMemoryRepository } from "../src/repository.js";
import { createApi } from "../src/api.js";

const STOREFRONT = "0x0000000000000000000000000000000000000001" as const;
const REGISTRY = "0x0000000000000000000000000000000000000003" as const;
const COLLECTION = "0x00000000000000000000000000000000000000aa" as const;
const ALICE = "0x00000000000000000000000000000000000000a1";
const BOB = "0x00000000000000000000000000000000000000b2";
const CAROL = "0x00000000000000000000000000000000000000c3";
const ZERO = "0x0000000000000000000000000000000000000000";

function single(from: string, to: string, id: bigint, value: bigint, block: bigint, tx: string, logIndex = 0, removed = false) {
  return {
    eventName: "TransferSingle",
    args: { operator: from, from, to, id, value },
    blockNumber: block,
    transactionHash: tx,
    logIndex,
    source: "collection" as const,
    address: COLLECTION,
    removed,
  };
}

function batch(from: string, to: string, ids: bigint[], values: bigint[], block: bigint, tx: string, logIndex = 0, removed = false) {
  return {
    eventName: "TransferBatch",
    args: { operator: from, from, to, ids, values },
    blockNumber: block,
    transactionHash: tx,
    logIndex,
    source: "collection" as const,
    address: COLLECTION,
    removed,
  };
}

describe("ERC-1155 collection watching", () => {
  it("watches TransferSingle and TransferBatch alongside ERC-721 Transfer and collection admin events", () => {
    const names = COLLECTION_EVENTS.map((e) => e.name);
    expect(names.slice(0, 3)).toEqual(["Transfer", "TransferSingle", "TransferBatch"]);
    for (const name of ["URI", "ContractURIUpdated", "SaleToggled", "ProvenanceCommitted", "ArtMinted", "FeeAccrued", "ProceedsWithdrawn", "Withdrawn", "WithdrawnTo", "DefaultRoyaltyUpdated", "Approval", "ApprovalForAll", "OwnershipTransferred", "MetadataUpdate", "BatchMetadataUpdate"]) {
      expect(names).toContain(name);
    }
  });

  it("mints, transfers and burns update per-owner balances; zero address holds none", async () => {
    const repo = new InMemoryRepository();
    await applyLog(repo, single(ZERO, ALICE, 1n, 10n, 10n, "0xmint"));
    await applyLog(repo, single(ALICE, BOB, 1n, 4n, 11n, "0xsale"));
    await applyLog(repo, single(BOB, ZERO, 1n, 1n, 12n, "0xburn"));

    expect((await repo.getCollection1155Balance(COLLECTION, "1", ALICE))?.balance).toBe("6");
    expect((await repo.getCollection1155Balance(COLLECTION, "1", BOB))?.balance).toBe("3");
    expect(await repo.getCollection1155Balance(COLLECTION, "1", ZERO)).toBeNull();
    expect((await repo.getCollections())[0].standard).toBe("erc1155");
    const holders = await repo.getCollection1155Balances(COLLECTION, "1");
    expect(holders.map((h) => [h.owner, h.balance])).toEqual([[ALICE, "6"], [BOB, "3"]]);
  });

  it("batch entries dedupe by batch index and replay cannot double-count", async () => {
    const repo = new InMemoryRepository();
    const mint = batch(ZERO, ALICE, [1n, 2n, 2n], [5n, 3n, 2n], 10n, "0xbatch", 7);
    await applyLog(repo, mint);
    await applyLog(repo, mint); // exact replay
    await applyLog(repo, batch(ALICE, BOB, [1n, 2n], [2n, 5n], 11n, "0xbatch2", 0));

    expect(repo.collection1155Transfers).toHaveLength(5);
    expect((await repo.getCollection1155Balance(COLLECTION, "1", ALICE))?.balance).toBe("3");
    expect((await repo.getCollection1155Balance(COLLECTION, "2", ALICE))?.balance).toBe("0");
    expect((await repo.getCollection1155Balance(COLLECTION, "2", BOB))?.balance).toBe("5");
    // Sold-out holder reads 0 individually but leaves the holders list.
    expect((await repo.getCollection1155Balances(COLLECTION, "2")).map((h) => h.owner)).toEqual([BOB]);
  });

  it("out-of-order backfill converges and markers only move forward", async () => {
    const repo = new InMemoryRepository();
    // Secondary transfer indexed before its mint (backfill order).
    await applyLog(repo, single(ALICE, BOB, 1n, 4n, 12n, "0xsale", 3));
    await applyLog(repo, single(ZERO, ALICE, 1n, 10n, 10n, "0xmint", 1));

    const alice = await repo.getCollection1155Balance(COLLECTION, "1", ALICE);
    expect(alice?.balance).toBe("6");
    // Marker stays at the newer transfer, not the older backfilled mint.
    expect(alice?.updatedBlock).toBe("12");
    expect(alice?.updatedLogIndex).toBe(3);
    expect((await repo.getCollection1155Balance(COLLECTION, "1", BOB))?.balance).toBe("4");
  });

  it("reorg removal reverts single and whole-batch balances", async () => {
    const repo = new InMemoryRepository();
    await applyLog(repo, batch(ZERO, ALICE, [1n, 2n], [10n, 8n], 10n, "0xmint", 0));
    await applyLog(repo, single(ALICE, BOB, 1n, 4n, 11n, "0xsale", 0));
    await applyLog(repo, batch(ALICE, CAROL, [1n, 2n], [1n, 8n], 12n, "0xbatch", 5));

    // Remove the batch log: every entry reverts at once.
    await applyLog(repo, batch(ALICE, CAROL, [1n, 2n], [1n, 8n], 12n, "0xbatch", 5, true));
    expect((await repo.getCollection1155Balance(COLLECTION, "1", ALICE))?.balance).toBe("6");
    expect((await repo.getCollection1155Balance(COLLECTION, "2", ALICE))?.balance).toBe("8");
    expect(await repo.getCollection1155Balance(COLLECTION, "1", CAROL)).toBeNull();

    // Remove the sale, then the mint: balances unwind to nothing.
    await applyLog(repo, single(ALICE, BOB, 1n, 4n, 11n, "0xsale", 0, true));
    expect((await repo.getCollection1155Balance(COLLECTION, "1", ALICE))?.balance).toBe("10");
    expect(await repo.getCollection1155Balance(COLLECTION, "1", BOB)).toBeNull();
    await applyLog(repo, batch(ZERO, ALICE, [1n, 2n], [10n, 8n], 10n, "0xmint", 0, true));
    expect(await repo.getCollection1155Balances(COLLECTION)).toEqual([]);
    expect(repo.collection1155Transfers).toHaveLength(0);
    // Removing an unknown log is a no-op.
    await applyLog(repo, single(ALICE, BOB, 1n, 1n, 99n, "0xunknown", 0, true));
  });

  it("self-transfers net zero and malformed batches throw", async () => {
    const repo = new InMemoryRepository();
    await applyLog(repo, single(ZERO, ALICE, 1n, 5n, 10n, "0xmint"));
    await applyLog(repo, single(ALICE, ALICE, 1n, 5n, 11n, "0xself"));
    expect((await repo.getCollection1155Balance(COLLECTION, "1", ALICE))?.balance).toBe("5");
    await expect(applyLog(repo, batch(ALICE, BOB, [1n, 2n], [1n], 12n, "0xbad"))).rejects.toThrow(/length mismatch/);
  });

  it("discovers via registry and polls 1155 logs under the collection cursor", async () => {
    const repo = new InMemoryRepository();
    const client = {
      getBlockNumber: async () => 20n,
      getLogs: async (params: { address: unknown; fromBlock: bigint; toBlock: bigint }) => {
        if (params.address === REGISTRY) {
          return params.fromBlock <= 12n && 12n <= params.toBlock
            ? [{
                eventName: "CollectionRegistered",
                args: { collection: COLLECTION, artist: ALICE, name: "Editions", category: "art" },
                blockNumber: 12n, transactionHash: "0xreg", logIndex: 0, address: REGISTRY,
              }]
            : [];
        }
        if (params.address === COLLECTION) {
          const all = [
            { ...batch(ZERO, ALICE, [1n], [10n], 11n, "0xm", 0), source: undefined },
            { ...single(ALICE, BOB, 1n, 3n, 15n, "0xs", 2), source: undefined },
          ];
          return all.filter((l) => l.blockNumber >= params.fromBlock && l.blockNumber <= params.toBlock);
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

    const [collection] = await repo.getCollections();
    expect(collection).toMatchObject({ standard: "erc1155", lastIndexedBlock: "20" });
    expect((await repo.getCollection1155Balance(COLLECTION, "1", ALICE))?.balance).toBe("7");
    expect((await repo.getCollection1155Balance(COLLECTION, "1", BOB))?.balance).toBe("3");
  });

  it("serves balances API consistent with collection token endpoints", async () => {
    const repo = new InMemoryRepository();
    await applyLog(repo, batch(ZERO, ALICE, [1n, 2n], [10n, 8n], 10n, "0xmint"));
    await applyLog(repo, single(ALICE, BOB, 1n, 10n, 11n, "0xsale"));
    const server = createApi(repo);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no port");
    const base = `http://127.0.0.1:${address.port}`;
    try {
      const all = await (await fetch(`${base}/collections/${COLLECTION}/balances`)).json();
      expect(all.map((b: { tokenId: string; owner: string }) => [b.tokenId, b.owner])).toEqual([
        ["1", BOB],
        ["2", ALICE],
      ]);
      const holders = await (await fetch(`${base}/collections/${COLLECTION}/tokens/1/balances`)).json();
      expect(holders).toHaveLength(1);
      const bob = await (await fetch(`${base}/collections/${COLLECTION}/tokens/1/balances/${BOB}`)).json();
      expect(bob.balance).toBe("10");
      const alice = await (await fetch(`${base}/collections/${COLLECTION}/tokens/1/balances/${ALICE}`)).json();
      expect(alice.balance).toBe("0");
      expect((await fetch(`${base}/collections/${COLLECTION}/tokens/1/balances/${CAROL}`)).status).toBe(404);
      const collections = await (await fetch(`${base}/collections`)).json();
      expect(collections[0].standard).toBe("erc1155");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
