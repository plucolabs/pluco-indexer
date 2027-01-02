import { describe, expect, it } from "vitest";
import {
  decodeEventLog,
  decodeFunctionResult,
  encodeAbiParameters,
  encodeEventTopics,
  parseAbiParameters,
} from "viem";
import { applyLog } from "../src/handlers.js";
import {
  COLLECTION_ARTIST_CHANGED,
  COLLECTION_METADATA_UPDATED,
  DELISTED,
  RANGE_RESERVED,
  REGISTRY_GET,
  SOLD,
  pollOnce,
} from "../src/indexer.js";
import { InMemoryRepository } from "../src/repository.js";
import { createApi } from "../src/api.js";

/**
 * Alignment to pluco-core 9a7c378 (since 8de1554):
 * - Marketplace Delisted is emitted on every listing close (cancel, buy,
 *   acceptOffer, relist), before Sold/OfferAccepted/Listed of the same tx;
 *   the guarded buy overload leaves Sold unchanged.
 * - Storefront RangeReserved gains `buyer` after `creator` (non-indexed).
 * - Registry setNameCategory emits CollectionMetadataUpdated(collection,
 *   metadataURI) — name/category are not in the log, so the poller
 *   re-reads get(collection); syncArtist stays permissionless and still
 *   emits CollectionArtistChanged (there is no ArtistSynced event).
 * - Factory collectionsPage is read-only; new errors/constants index nothing.
 */

const STOREFRONT = "0x0000000000000000000000000000000000000001" as const;
const REGISTRY = "0x0000000000000000000000000000000000000003" as const;
const COLLECTION = "0x1111111111111111111111111111111111111111";
const SELLER = "0x2222222222222222222222222222222222222222";
const BUYER = "0x3333333333333333333333333333333333333333";
const CREATOR = "0x4444444444444444444444444444444444444444";
const ZERO = "0x0000000000000000000000000000000000000000";

function signature(event: { name: string; inputs?: Array<{ name: string; type: string; indexed?: boolean }> }): string {
  const inputs = (event.inputs ?? []).map((i) => `${i.type}${i.indexed ? " indexed" : ""} ${i.name}`).join(",");
  return `${event.name}(${inputs})`;
}

describe("core 9a7c378 event signatures", () => {
  it("match the core sources exactly", () => {
    expect(signature(RANGE_RESERVED)).toBe(
      "RangeReserved(uint256 indexed rangeId,bytes32 indexed voucherHash,address indexed creator,address buyer,uint256 rangeStart,uint256 rangeEnd,uint256 price,uint64 expiresAt)",
    );
    // Guarded buy overload: Sold is unchanged.
    expect(signature(SOLD)).toBe(
      "Sold(uint256 indexed listingId,address indexed buyer,uint256 price,uint256 royalty,uint256 fee,address paymentToken)",
    );
    expect(signature(DELISTED)).toBe("Delisted(uint256 indexed listingId)");
    expect(signature(COLLECTION_METADATA_UPDATED)).toBe(
      "CollectionMetadataUpdated(address indexed collection,string metadataURI)",
    );
    expect(signature(COLLECTION_ARTIST_CHANGED)).toBe(
      "CollectionArtistChanged(address indexed collection,address indexed previousArtist,address indexed newArtist)",
    );
  });

  it("decodes the new RangeReserved encoding (buyer first in data) and stores/exposes buyer", async () => {
    const voucherHash = ("0x" + "11".repeat(32)) as `0x${string}`;
    const topics = encodeEventTopics({
      abi: [RANGE_RESERVED],
      eventName: "RangeReserved",
      args: { rangeId: 1n, voucherHash, creator: CREATOR as `0x${string}` },
    });
    const data = encodeAbiParameters(parseAbiParameters("address,uint256,uint256,uint256,uint64"), [
      BUYER as `0x${string}`,
      1n,
      3n,
      100n,
      2000000000n,
    ]);
    const decoded = decodeEventLog({ abi: [RANGE_RESERVED], topics, data });
    expect(decoded.args).toMatchObject({ buyer: BUYER, creator: CREATOR, rangeStart: 1n, price: 100n });

    const repo = new InMemoryRepository();
    const log = {
      eventName: "RangeReserved",
      args: decoded.args as Record<string, unknown>,
      blockNumber: 10n,
      transactionHash: "0xrange",
      logIndex: 0,
      source: "storefront" as const,
    };
    await applyLog(repo, log);
    await applyLog(repo, log); // replay: still one range, buyer kept
    const listings = await repo.getListings();
    expect(listings).toHaveLength(1);
    expect(listings[0]).toMatchObject({ buyer: BUYER, creator: CREATOR });

    const server = createApi(repo);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no port");
    const body = await (await fetch(`http://127.0.0.1:${address.port}/listings`)).json();
    expect(body[0].buyer).toBe(BUYER);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("replay backfills buyer onto a pre-buyer-field range row", async () => {
    const repo = new InMemoryRepository();
    const base = {
      rangeId: "1",
      voucherHash: "0x" + "11".repeat(32),
      creator: CREATOR,
      rangeStart: "1",
      rangeEnd: "3",
      price: "100",
      expiresAt: "2000",
      blockNumber: "10",
      txHash: "0xrange",
    };
    await repo.upsertRange({ ...base, buyer: null });
    await repo.upsertRange({ ...base, buyer: BUYER });
    expect((await repo.getListings())[0].buyer).toBe(BUYER);
  });

  it("registry get() ABI decodes the Collection tuple", () => {
    const data = encodeAbiParameters([{ type: "tuple", components: REGISTRY_GET.outputs[0].components }], [
      {
        collection: COLLECTION as `0x${string}`,
        artist: CREATOR as `0x${string}`,
        name: "Renamed",
        category: "",
        metadataURI: "ipfs://meta",
        registeredAt: 1n,
        active: true,
      },
    ]);
    const row = decodeFunctionResult({ abi: [REGISTRY_GET], functionName: "get", data }) as Record<string, unknown>;
    expect(row).toMatchObject({ name: "Renamed", category: "", metadataURI: "ipfs://meta" });
  });
});

describe("Delisted on every close (core 9a7c378)", () => {
  const listed = (listingId: bigint, block: bigint, logIndex: number, tx = "0xlist") => ({
    eventName: "Listed",
    args: { listingId, collection: COLLECTION, tokenId: 7n, seller: SELLER, price: "900", paymentToken: ZERO },
    blockNumber: block,
    transactionHash: tx,
    logIndex,
    source: "marketplace" as const,
  });
  const delisted = (listingId: bigint, block: bigint, logIndex: number, tx: string) => ({
    eventName: "Delisted",
    args: { listingId },
    blockNumber: block,
    transactionHash: tx,
    logIndex,
    source: "marketplace" as const,
  });
  const sold = (listingId: bigint, block: bigint, logIndex: number, tx: string) => ({
    eventName: "Sold",
    args: { listingId, buyer: BUYER, price: "900", royalty: "45", fee: "22", paymentToken: ZERO },
    blockNumber: block,
    transactionHash: tx,
    logIndex,
    source: "marketplace" as const,
  });

  it("buy: Delisted then Sold closes once, one sale, replays/out-of-order converge", async () => {
    const repo = new InMemoryRepository();
    await applyLog(repo, listed(1n, 10n, 0));
    // _close emits Delisted before Sold in the buy transaction.
    await applyLog(repo, delisted(1n, 11n, 3, "0xbuy"));
    await applyLog(repo, sold(1n, 11n, 4, "0xbuy"));
    expect(await repo.getMarketListings()).toEqual([]);
    let sales = await repo.getMarketSales();
    expect(sales).toHaveLength(1);
    // Enrichment still works although Delisted closed the listing first.
    expect(sales[0]).toMatchObject({ collection: COLLECTION, tokenId: "7", seller: SELLER, buyer: BUYER });

    // Full replay, and Delisted replayed after Sold: no double sale, no resurrection.
    await applyLog(repo, listed(1n, 10n, 0));
    await applyLog(repo, sold(1n, 11n, 4, "0xbuy"));
    await applyLog(repo, delisted(1n, 11n, 3, "0xbuy"));
    await applyLog(repo, delisted(1n, 11n, 3, "0xbuy"));
    expect(await repo.getMarketListings()).toEqual([]);
    sales = await repo.getMarketSales();
    expect(sales).toHaveLength(1);
  });

  it("acceptOffer: Delisted closes the token's listing before OfferAccepted", async () => {
    const repo = new InMemoryRepository();
    await applyLog(repo, listed(1n, 10n, 0));
    await applyLog(repo, {
      eventName: "OfferMade",
      args: { offerId: 1n, collection: COLLECTION, tokenId: 7n, bidder: BUYER, amount: "800", expiresAt: 2000n, paymentToken: ZERO },
      blockNumber: 10n,
      transactionHash: "0xoffer",
      logIndex: 1,
      source: "marketplace",
    });
    await applyLog(repo, delisted(1n, 12n, 2, "0xaccept"));
    const accepted = {
      eventName: "OfferAccepted",
      args: { offerId: 1n, seller: SELLER, amount: "800", royalty: "40", fee: "20", paymentToken: ZERO },
      blockNumber: 12n,
      transactionHash: "0xaccept",
      logIndex: 3,
      source: "marketplace" as const,
    };
    await applyLog(repo, accepted);
    await applyLog(repo, accepted); // replay
    await applyLog(repo, delisted(1n, 12n, 2, "0xaccept")); // replay after
    expect(await repo.getMarketListings()).toEqual([]);
    expect(await repo.getMarketOffers()).toEqual([]);
    const sales = await repo.getMarketSales();
    expect(sales).toHaveLength(1);
    expect(sales[0]).toMatchObject({ kind: "offerAccepted", collection: COLLECTION, buyer: BUYER, seller: SELLER });
  });

  it("cancel and relist: Delisted alone closes; superseding Listed stays active", async () => {
    const repo = new InMemoryRepository();
    await applyLog(repo, listed(1n, 10n, 0));
    await applyLog(repo, delisted(1n, 11n, 0, "0xcancel"));
    expect(await repo.getMarketListings()).toEqual([]);
    expect(await repo.getMarketSales()).toEqual([]);

    // Relist while a listing is active: core closes the old id (Delisted)
    // then emits Listed for the new id in the same transaction.
    await applyLog(repo, listed(2n, 12n, 0, "0xlist2"));
    await applyLog(repo, delisted(2n, 13n, 1, "0xrelist"));
    await applyLog(repo, listed(3n, 13n, 2, "0xrelist"));
    const active = await repo.getMarketListings();
    expect(active.map((l) => l.listingId)).toEqual(["3"]);
  });
});

describe("registry setNameCategory / metadata re-read", () => {
  it("handler without a re-read moves metadataUri and preserves name/category", async () => {
    const repo = new InMemoryRepository();
    await applyLog(repo, {
      eventName: "CollectionRegistered",
      args: { collection: COLLECTION, artist: CREATOR, name: "Old", category: "art" },
      blockNumber: 10n,
      transactionHash: "0xreg",
      logIndex: 0,
      source: "registry",
    });
    await applyLog(repo, {
      eventName: "CollectionMetadataUpdated",
      args: { collection: COLLECTION, metadataURI: "ipfs://new" },
      blockNumber: 11n,
      transactionHash: "0xmeta",
      logIndex: 0,
      source: "registry",
    });
    const [collection] = await repo.getCollections();
    expect(collection).toMatchObject({ name: "Old", category: "art", metadataUri: "ipfs://new" });
    expect(repo.contractEvents.map((e) => e.eventName)).toEqual(["CollectionMetadataUpdated"]);
  });

  it("poller re-reads get() so setNameCategory name/category (incl. empty) land", async () => {
    const repo = new InMemoryRepository();
    const reads: Array<Record<string, unknown>> = [];
    const client = {
      getBlockNumber: async () => 20n,
      getLogs: async (params: { address: string }) => {
        if (params.address !== REGISTRY) return [];
        return [
          {
            eventName: "CollectionRegistered",
            args: { collection: COLLECTION, artist: CREATOR, name: "Old", category: "art" },
            blockNumber: 12n,
            transactionHash: "0xreg",
            logIndex: 0,
            address: REGISTRY,
          },
          {
            // setNameCategory: log carries only the unchanged metadataURI.
            eventName: "CollectionMetadataUpdated",
            args: { collection: COLLECTION, metadataURI: "ipfs://meta" },
            blockNumber: 15n,
            transactionHash: "0xrename",
            logIndex: 0,
            address: REGISTRY,
          },
        ];
      },
      readContract: async (params: Record<string, unknown>) => {
        reads.push(params);
        return {
          collection: COLLECTION,
          artist: CREATOR,
          name: "Renamed",
          category: "",
          metadataURI: "ipfs://meta",
          registeredAt: 1n,
          active: true,
        };
      },
    } as never;
    await pollOnce(repo, client, {
      rpcUrl: "http://127.0.0.1:8545",
      storefrontAddress: STOREFRONT,
      registryAddress: REGISTRY,
      startBlock: 10n,
      chunkSize: 100n,
    });
    // One cached re-read per collection per chunk, at the confirmed head.
    expect(reads).toHaveLength(1);
    expect(reads[0]).toMatchObject({ address: REGISTRY, functionName: "get", args: [COLLECTION], blockNumber: 20n });
    const [collection] = await repo.getCollections();
    expect(collection).toMatchObject({ name: "Renamed", category: "", metadataUri: "ipfs://meta", creator: CREATOR });
    expect(await repo.getCursor()).toBe(20n);
  });

  it("a failing registry re-read aborts the chunk before applying or advancing the cursor", async () => {
    const repo = new InMemoryRepository();
    const client = {
      getBlockNumber: async () => 20n,
      getLogs: async (params: { address: string }) =>
        params.address === REGISTRY
          ? [
              {
                eventName: "CollectionMetadataUpdated",
                args: { collection: COLLECTION, metadataURI: "ipfs://meta" },
                blockNumber: 15n,
                transactionHash: "0xrename",
                logIndex: 0,
                address: REGISTRY,
              },
            ]
          : [],
      readContract: async () => {
        throw new Error("rpc down");
      },
    } as never;
    await expect(
      pollOnce(repo, client, {
        rpcUrl: "http://127.0.0.1:8545",
        storefrontAddress: STOREFRONT,
        registryAddress: REGISTRY,
        startBlock: 10n,
        chunkSize: 100n,
      }),
    ).rejects.toThrow(/rpc down/);
    expect(await repo.getCursor()).toBeNull();
    expect(await repo.getCollections()).toEqual([]);
  });
});
