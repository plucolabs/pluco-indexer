import { describe, expect, it } from "vitest";
import { createApi } from "../src/api.js";
import { parseConfig } from "../src/config.js";
import { applyLog } from "../src/handlers.js";
import { pollOnce } from "../src/indexer.js";
import { InMemoryRepository } from "../src/repository.js";

const STOREFRONT = "0x0000000000000000000000000000000000000001" as const;
const MARKETPLACE = "0x0000000000000000000000000000000000000002" as const;
const ATTESTATION = "0x0000000000000000000000000000000000000005" as const;
const COLLECTION = "0x00000000000000000000000000000000000000aa" as const;
const ALICE = "0x00000000000000000000000000000000000000a1";
const BOB = "0x00000000000000000000000000000000000000b2";
const ZERO = "0x0000000000000000000000000000000000000000";

async function serve(repo: InMemoryRepository) {
  const server = createApi(repo);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  return { server, base: `http://127.0.0.1:${address.port}` };
}

describe("adversarial comb regressions", () => {
  it("storefront piece owner is chain-order guarded against replays and mint replays", async () => {
    const repo = new InMemoryRepository();
    const log = (eventName: string, args: Record<string, unknown>, block: bigint, tx: string, logIndex = 0) =>
      applyLog(repo, { eventName, args, blockNumber: block, transactionHash: tx, logIndex, source: "storefront" });
    await log("Transfer", { from: ZERO, to: ALICE, tokenId: 1n }, 10n, "0xm", 0);
    await log("Mint", { tokenId: 1n, buyer: ALICE, creator: BOB, price: 5n, fee: 1n }, 10n, "0xm", 2);
    await log("Transfer", { from: ALICE, to: BOB, tokenId: 1n }, 12n, "0xs", 0);
    expect((await repo.getPiece("1"))?.owner).toBe(BOB);
    // Crash-before-cursor replay of the mint chunk must not revert ownership.
    await log("Transfer", { from: ZERO, to: ALICE, tokenId: 1n }, 10n, "0xm", 0);
    await log("Mint", { tokenId: 1n, buyer: ALICE, creator: BOB, price: 5n, fee: 1n }, 10n, "0xm", 2);
    expect((await repo.getPiece("1"))?.owner).toBe(BOB);
    expect((await repo.getPiece("1"))?.creator).toBe(BOB);
  });

  it("same-block Listed replay cannot resurrect a Delisted listing; placeholder fields backfill", async () => {
    const repo = new InMemoryRepository();
    const listed = {
      eventName: "Listed",
      args: { listingId: 1n, collection: COLLECTION, tokenId: 7n, seller: ALICE, price: 10n, paymentToken: ZERO },
      blockNumber: 10n, transactionHash: "0xa", logIndex: 1, source: "marketplace" as const,
    };
    await applyLog(repo, listed);
    await applyLog(repo, { eventName: "Delisted", args: { listingId: 1n }, blockNumber: 10n, transactionHash: "0xb", logIndex: 5, source: "marketplace" });
    await applyLog(repo, listed); // replay
    expect(await repo.getMarketListings()).toEqual([]);

    // Delisted seen before Listed (partial start): fields fill, stays closed,
    // and a Sold recorded in between gets its enrichment backfilled.
    await applyLog(repo, { eventName: "Sold", args: { listingId: 2n, buyer: BOB, price: 9n, royalty: 0n, fee: 0n, paymentToken: ZERO }, blockNumber: 11n, transactionHash: "0xc", logIndex: 0, source: "marketplace" });
    expect((await repo.getMarketSales())[0].collection).toBeNull();
    await applyLog(repo, { ...listed, args: { ...listed.args, listingId: 2n }, blockNumber: 9n, transactionHash: "0xd", logIndex: 0 });
    const sale = (await repo.getMarketSales())[0];
    expect(sale).toMatchObject({ collection: COLLECTION, tokenId: "7", seller: ALICE });
    expect(await repo.getMarketListings()).toEqual([]); // listing 2 closed by Sold, not resurrected
  });

  it("removed non-collection logs are never applied as canonical", async () => {
    const repo = new InMemoryRepository();
    await applyLog(repo, {
      eventName: "Sold",
      args: { listingId: 1n, buyer: BOB, price: 9n, royalty: 0n, fee: 0n, paymentToken: ZERO },
      blockNumber: 10n, transactionHash: "0xr", logIndex: 0, source: "marketplace", removed: true,
    });
    await applyLog(repo, {
      eventName: "Transfer", args: { from: ZERO, to: ALICE, tokenId: 1n },
      blockNumber: 10n, transactionHash: "0xr", logIndex: 1, source: "storefront", removed: true,
    });
    expect(await repo.getMarketSales()).toEqual([]);
    expect(await repo.getPiece("1")).toBeNull();
  });

  it("collection admin and attestation events land in contract_events with their source", async () => {
    const repo = new InMemoryRepository();
    await applyLog(repo, {
      eventName: "ArtMinted", args: { to: ALICE, tokenId: 1n, uri: "ipfs://x" },
      blockNumber: 10n, transactionHash: "0xa", logIndex: 0, source: "collection", address: COLLECTION,
    });
    await applyLog(repo, {
      eventName: "CreatorClaimed",
      args: { claimId: "0x" + "11".repeat(32), collection: COLLECTION, tokenId: 1n, creator: ALICE, statementHash: "0x" + "22".repeat(32), contentHash: "0x" + "33".repeat(32), validUntil: 2000000000n, nonce: 0n, evidenceURI: "ipfs://e" },
      blockNumber: 11n, transactionHash: "0xb", logIndex: 0, source: "attestation", address: ATTESTATION,
    });
    await applyLog(repo, {
      eventName: "DefaultRoyaltyUpdated", args: { receiver: ALICE, feeBps: 500n },
      blockNumber: 12n, transactionHash: "0xc", logIndex: 0, source: "collection", address: COLLECTION,
    });
    await applyLog(repo, {
      eventName: "WithdrawnTo", args: { account: ALICE, recipient: BOB, amount: 42n },
      blockNumber: 12n, transactionHash: "0xc", logIndex: 1, source: "collection", address: COLLECTION,
    });
    expect(repo.contractEvents.map((e) => `${e.source}:${e.eventName}`)).toEqual([
      "collection:ArtMinted",
      "attestation:CreatorClaimed",
      "collection:DefaultRoyaltyUpdated",
      "collection:WithdrawnTo",
    ]);
    expect(repo.contractEvents[3].args).toMatchObject({ account: ALICE, recipient: BOB, amount: "42" });
    expect(repo.contractEvents[0].address).toBe(COLLECTION);
  });

  it("artist change updates creator and config discovery upgrades to registry source", async () => {
    const repo = new InMemoryRepository();
    await repo.ensureCollection({ address: COLLECTION, creator: null, name: null, category: null, source: "config", discoveredBlock: "5", startBlock: "5" });
    await applyLog(repo, {
      eventName: "CollectionRegistered", args: { collection: COLLECTION, artist: ALICE, name: "S", category: "art" },
      blockNumber: 6n, transactionHash: "0xr", logIndex: 0, source: "registry",
    });
    await applyLog(repo, {
      eventName: "CollectionArtistChanged", args: { collection: COLLECTION, previousArtist: ALICE, newArtist: BOB },
      blockNumber: 7n, transactionHash: "0xr2", logIndex: 0, source: "registry",
    });
    const [collection] = await repo.getCollections();
    expect(collection.source).toBe("registry");
    expect(collection.creator).toBe(BOB);
  });

  it("discovery skips the configured core contracts themselves", async () => {
    const repo = new InMemoryRepository();
    const client = {
      getBlockNumber: async () => 10n,
      getLogs: async (params: { address: unknown }) => {
        if (params.address === MARKETPLACE) {
          return [{
            eventName: "Listed",
            args: { listingId: 1n, collection: STOREFRONT, tokenId: 1n, seller: ALICE, price: 5n, paymentToken: ZERO },
            blockNumber: 8n, transactionHash: "0xl", logIndex: 0, address: MARKETPLACE,
          }];
        }
        return [];
      },
    } as never;
    await pollOnce(repo, client, {
      rpcUrl: "http://127.0.0.1:8545", storefrontAddress: STOREFRONT, marketplaceAddress: MARKETPLACE,
      startBlock: 5n, chunkSize: 100n,
    });
    expect(await repo.getCollections()).toEqual([]);
    expect(await repo.getMarketListings()).toHaveLength(1);
  });

  it("pending logs without block identity are skipped, not applied at block 0", async () => {
    const repo = new InMemoryRepository();
    const client = {
      getBlockNumber: async () => 10n,
      getLogs: async () => [
        { eventName: "Mint", args: { tokenId: 1n, buyer: ALICE, creator: BOB, price: 5n, fee: 1n }, blockNumber: null, transactionHash: null, logIndex: null },
        { eventName: "Mint", args: { tokenId: 2n, buyer: ALICE, creator: BOB, price: 5n, fee: 1n }, blockNumber: 9n, transactionHash: "0xm", logIndex: 0 },
      ],
    } as never;
    await pollOnce(repo, client, { rpcUrl: "http://127.0.0.1:8545", storefrontAddress: STOREFRONT, startBlock: 5n, chunkSize: 100n });
    expect(await repo.getPiece("1")).toBeNull();
    expect((await repo.getPiece("2"))?.owner).toBe(ALICE);
  });

  it("a single dense block splits the event set instead of stalling", async () => {
    const repo = new InMemoryRepository();
    const client = {
      getBlockNumber: async () => 10n,
      getLogs: async (params: { events: unknown[] }) => {
        if (params.events.length > 2) throw new Error("query returned more than 10000 results");
        return [];
      },
    } as never;
    await pollOnce(repo, client, { rpcUrl: "http://127.0.0.1:8545", storefrontAddress: STOREFRONT, startBlock: 10n, chunkSize: 1n });
    expect(await repo.getCursor()).toBe(10n);
  });

  it("confirmations beyond head index nothing", async () => {
    const repo = new InMemoryRepository();
    let called = false;
    const client = {
      getBlockNumber: async () => 3n,
      getLogs: async () => { called = true; return []; },
    } as never;
    const head = await pollOnce(repo, client, {
      rpcUrl: "http://127.0.0.1:8545", storefrontAddress: STOREFRONT, startBlock: 0n, chunkSize: 10n, confirmations: 5n,
    });
    expect(head).toBe(-2n);
    expect(called).toBe(false);
    expect(await repo.getCursor()).toBeNull();
  });

  it("malformed numeric event fields throw instead of writing empty strings", async () => {
    const repo = new InMemoryRepository();
    await expect(applyLog(repo, {
      eventName: "Mint", args: { tokenId: "abc", buyer: ALICE, creator: BOB, price: 5n, fee: 1n },
      blockNumber: 10n, transactionHash: "0xm", logIndex: 0, source: "storefront",
    })).rejects.toThrow(/Malformed Mint/);
  });

  it("config rejects zero/duplicate addresses, bad URLs and overflow values; empty means unset", () => {
    const env = { DATABASE_URL: "postgres://x", STOREFRONT_ADDRESS: STOREFRONT };
    expect(() => parseConfig({ ...env, STOREFRONT_ADDRESS: ZERO })).toThrow(/STOREFRONT_ADDRESS/);
    expect(() => parseConfig({ ...env, MARKETPLACE_ADDRESS: STOREFRONT })).toThrow(/MARKETPLACE_ADDRESS/);
    expect(() => parseConfig({ ...env, COLLECTION_ADDRESSES: STOREFRONT })).toThrow(/COLLECTION_ADDRESSES/);
    expect(() => parseConfig({ ...env, BASE_RPC_URL: "ftp://x" })).toThrow(/BASE_RPC_URL/);
    expect(() => parseConfig({ ...env, DATABASE_URL: "mysql://x" })).toThrow(/DATABASE_URL/);
    expect(() => parseConfig({ ...env, POLL_MS: "999999999999" })).toThrow(/POLL_MS/);
    expect(() => parseConfig({ ...env, PORT: "1e3" })).toThrow(/PORT/);
    expect(() => parseConfig({ ...env, CHUNK_SIZE: "999999999" })).toThrow(/CHUNK_SIZE/);
    const config = parseConfig({ ...env, MARKETPLACE_ADDRESS: "", PORT: "", COLLECTION_ADDRESSES: `${COLLECTION},${COLLECTION.toUpperCase().replace("0X", "0x")}` });
    expect(config.marketplaceAddress).toBeUndefined();
    expect(config.port).toBe(8787);
    expect(config.collectionAddresses).toEqual([COLLECTION]); // deduped case-insensitively
    expect(parseConfig({ ...env, ATTESTATION_ADDRESS: ATTESTATION }).attestationAddress).toBe(ATTESTATION);
  });

  it("pollOnce validates rpcUrl, duplicate and zero addresses", async () => {
    const repo = new InMemoryRepository();
    const client = { getBlockNumber: async () => 1n, getLogs: async () => [] } as never;
    const base = { rpcUrl: "http://127.0.0.1:8545", storefrontAddress: STOREFRONT, startBlock: 0n, chunkSize: 10n };
    await expect(pollOnce(repo, client, { ...base, rpcUrl: "not a url" })).rejects.toThrow(/rpcUrl/);
    await expect(pollOnce(repo, client, { ...base, marketplaceAddress: STOREFRONT })).rejects.toThrow(/marketplaceAddress/);
    await expect(pollOnce(repo, client, { ...base, storefrontAddress: ZERO as never })).rejects.toThrow(/storefrontAddress/);
    await expect(pollOnce(repo, client, { ...base, maxRetries: -1 })).rejects.toThrow(/maxRetries/);
  });

  it("API paginates, validates page params, supports HEAD and normalizes token ids", async () => {
    const repo = new InMemoryRepository();
    for (const id of ["1", "2", "3"]) {
      await repo.upsertMarketListing({
        listingId: id, collection: COLLECTION, tokenId: id, seller: ALICE, price: "1",
        paymentToken: ZERO, active: true, blockNumber: "5", txHash: "0x" + id,
      });
    }
    await repo.recordMint({ tokenId: "1", buyer: ALICE, creator: BOB, price: "1", fee: "0", blockNumber: "5", txHash: "0xm", logIndex: 0 });
    await repo.setCursor(42n);
    const { server, base } = await serve(repo);
    try {
      const page1 = await (await fetch(`${base}/market/listings?limit=2`)).json();
      expect(page1.map((l: { listingId: string }) => l.listingId)).toEqual(["3", "2"]);
      const page2 = await (await fetch(`${base}/market/listings?limit=2&offset=2`)).json();
      expect(page2.map((l: { listingId: string }) => l.listingId)).toEqual(["1"]);
      expect((await fetch(`${base}/market/listings?limit=0`)).status).toBe(400);
      expect((await fetch(`${base}/market/listings?limit=1001`)).status).toBe(400);
      expect((await fetch(`${base}/market/listings?offset=-1`)).status).toBe(400);
      expect(await (await fetch(`${base}/health`)).json()).toEqual({ ok: true, lastIndexedBlock: "42" });
      const head = await fetch(`${base}/health`, { method: "HEAD" });
      expect(head.status).toBe(200);
      expect(await head.text()).toBe("");
      expect((await (await fetch(`${base}/pieces/001`)).json()).owner).toBe(ALICE);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("API 500s do not leak internal error text", async () => {
    const repo = new InMemoryRepository();
    repo.getCursor = async () => { throw new Error("postgres://user:secret@host/db connection refused"); };
    const { server, base } = await serve(repo);
    try {
      const res = await fetch(`${base}/health`);
      expect(res.status).toBe(500);
      const body = await res.text();
      expect(body).not.toContain("secret");
      expect(JSON.parse(body)).toEqual({ error: "internal error" });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
