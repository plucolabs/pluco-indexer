import { describe, expect, it } from "vitest";
import { applyLog } from "../src/handlers.js";
import { createApi } from "../src/api.js";
import { parseConfig } from "../src/config.js";
import { pollOnce } from "../src/indexer.js";
import { InMemoryRepository } from "../src/repository.js";

const COLLECTION = "0x1111111111111111111111111111111111111111";
const SELLER = "0x2222222222222222222222222222222222222222";
const BUYER = "0x3333333333333333333333333333333333333333";
const ZERO = "0x0000000000000000000000000000000000000000";

describe("PlucoMarketplace event handlers", () => {
  it("indexes listings, price updates, sales, offers and admin events", async () => {
    const repo = new InMemoryRepository();
    const base = { blockNumber: 200n, transactionHash: "0xmkt", source: "marketplace" as const };

    await applyLog(repo, {
      eventName: "Listed",
      args: { listingId: 1n, collection: COLLECTION, tokenId: 7n, seller: SELLER, price: "1000", paymentToken: ZERO },
      logIndex: 0,
      ...base,
    });
    await applyLog(repo, {
      eventName: "PriceUpdated",
      args: { listingId: 1n, price: "900", paymentToken: ZERO },
      logIndex: 1,
      ...base,
    });
    let listings = await repo.getMarketListings();
    expect(listings).toHaveLength(1);
    expect(listings[0].price).toBe("900");
    expect(listings[0].collection).toBe(COLLECTION);

    await applyLog(repo, {
      eventName: "Sold",
      args: { listingId: 1n, buyer: BUYER, price: "900", royalty: "45", fee: "22", paymentToken: ZERO },
      logIndex: 2,
      ...base,
    });
    listings = await repo.getMarketListings();
    expect(listings).toHaveLength(0);
    let sales = await repo.getMarketSales();
    expect(sales).toHaveLength(1);
    // Sold carries no collection/tokenId/seller: enriched from the listing.
    expect(sales[0]).toMatchObject({ kind: "sold", collection: COLLECTION, tokenId: "7", seller: SELLER, buyer: BUYER, royalty: "45", fee: "22" });

    await applyLog(repo, {
      eventName: "OfferMade",
      args: { offerId: 1n, collection: COLLECTION, tokenId: 7n, bidder: BUYER, amount: "800", expiresAt: 2000000000n, paymentToken: ZERO },
      logIndex: 3,
      ...base,
    });
    await applyLog(repo, {
      eventName: "OfferMade",
      args: { offerId: 2n, collection: COLLECTION, tokenId: 8n, bidder: BUYER, amount: "700", expiresAt: 2000000000n, paymentToken: ZERO },
      logIndex: 4,
      ...base,
    });
    await applyLog(repo, { eventName: "OfferCancelled", args: { offerId: 2n }, logIndex: 5, ...base });
    expect((await repo.getMarketOffers()).map((o) => o.offerId)).toEqual(["1"]);

    await applyLog(repo, {
      eventName: "OfferAccepted",
      args: { offerId: 1n, seller: SELLER, amount: "800", royalty: "40", fee: "20", paymentToken: ZERO },
      logIndex: 6,
      ...base,
    });
    expect(await repo.getMarketOffers()).toHaveLength(0);
    sales = await repo.getMarketSales();
    expect(sales).toHaveLength(2);
    // OfferAccepted carries no collection/tokenId/bidder: enriched from the offer.
    expect(sales[0]).toMatchObject({ kind: "offerAccepted", collection: COLLECTION, tokenId: "7", seller: SELLER, buyer: BUYER });

    // Duplicate sale replay is deduplicated by (txHash, logIndex).
    await applyLog(repo, {
      eventName: "OfferAccepted",
      args: { offerId: 1n, seller: SELLER, amount: "800", royalty: "40", fee: "20", paymentToken: ZERO },
      logIndex: 6,
      ...base,
    });
    expect(await repo.getMarketSales()).toHaveLength(2);

    // Admin events from both contracts land in contract_events with source.
    await applyLog(repo, { eventName: "Withdrawn", args: { account: SELLER, amount: "878", paymentToken: ZERO }, logIndex: 7, ...base });
    await applyLog(repo, {
      eventName: "Withdrawn",
      args: { account: SELLER, amount: "100" },
      logIndex: 8,
      blockNumber: 200n,
      transactionHash: "0xmkt",
      source: "storefront",
    });
    await applyLog(repo, { eventName: "FeeSet", args: { feeBps: 250n }, logIndex: 9, ...base });
    await applyLog(repo, {
      eventName: "WithdrawnTo",
      args: { account: SELLER, recipient: BUYER, amount: "50", paymentToken: ZERO },
      logIndex: 10,
      ...base,
    });
    await applyLog(repo, {
      eventName: "WithdrawnTo",
      args: { account: SELLER, recipient: BUYER, amount: "25" },
      logIndex: 11,
      blockNumber: 200n,
      transactionHash: "0xmkt",
      source: "storefront",
    });
    expect(repo.contractEvents.map((e) => `${e.source}:${e.eventName}`)).toEqual([
      "marketplace:Withdrawn",
      "storefront:Withdrawn",
      "marketplace:FeeSet",
      "marketplace:WithdrawnTo",
      "storefront:WithdrawnTo",
    ]);
    expect(repo.contractEvents[3].args).toMatchObject({ recipient: BUYER, paymentToken: ZERO });
    expect(repo.contractEvents[0].args.paymentToken).toBe(ZERO);
  });

  it("delists and expires, and tolerates events for unseen listings/offers", async () => {
    const repo = new InMemoryRepository();
    const base = { blockNumber: 10n, transactionHash: "0x1", source: "marketplace" as const };
    await applyLog(repo, { eventName: "Delisted", args: { listingId: 9n }, logIndex: 0, ...base });
    await applyLog(repo, { eventName: "OfferExpired", args: { offerId: 9n }, logIndex: 1, ...base });
    await applyLog(repo, {
      eventName: "Sold",
      args: { listingId: 10n, buyer: BUYER, price: "5", royalty: "0", fee: "0", paymentToken: ZERO },
      logIndex: 2,
      ...base,
    });
    expect(await repo.getMarketListings()).toHaveLength(0);
    expect(await repo.getMarketOffers()).toHaveLength(0);
    const sales = await repo.getMarketSales();
    expect(sales[0].collection).toBeNull();
    expect(sales[0].seller).toBeNull();
  });

  it("polls both contracts in chain order under one cursor", async () => {
    const repo = new InMemoryRepository();
    const calls: string[] = [];
    const fakeClient = {
      getBlockNumber: async () => 10n,
      getLogs: async (params: { address: string }) => {
        calls.push(params.address);
        if (params.address.endsWith("0001")) {
          return [{ eventName: "Mint", args: { tokenId: 1n, buyer: BUYER, creator: SELLER, price: "10", fee: "1" }, blockNumber: 5n, transactionHash: "0xa", logIndex: 3 }];
        }
        // Sold (logIndex 2) returned before Listed (logIndex 1) would break
        // enrichment if applied out of order; the poller sorts by logIndex.
        return [
          { eventName: "Sold", args: { listingId: 1n, buyer: BUYER, price: "900", royalty: "0", fee: "0", paymentToken: ZERO }, blockNumber: 5n, transactionHash: "0xb", logIndex: 2 },
          { eventName: "Listed", args: { listingId: 1n, collection: COLLECTION, tokenId: 7n, seller: SELLER, price: "900", paymentToken: ZERO }, blockNumber: 5n, transactionHash: "0xb", logIndex: 1 },
        ];
      },
    } as never;
    await pollOnce(repo, fakeClient, {
      rpcUrl: "http://127.0.0.1:8545",
      storefrontAddress: "0x0000000000000000000000000000000000000001",
      marketplaceAddress: "0x0000000000000000000000000000000000000002",
      startBlock: 5n,
      chunkSize: 10n,
    });
    expect(calls).toHaveLength(3); // storefront + marketplace + discovered collection Transfer watch
    expect(await repo.getCursor()).toBe(10n);
    const sales = await repo.getMarketSales();
    expect(sales[0].collection).toBe(COLLECTION);
    expect((await repo.getPiece("1"))?.owner).toBe(BUYER);
  });

  it("rejects a zero chunk size instead of looping forever", async () => {
    const repo = new InMemoryRepository();
    const client = { getBlockNumber: async () => 10n, getLogs: async () => [] } as never;
    await expect(
      pollOnce(repo, client, {
        rpcUrl: "http://127.0.0.1:8545",
        storefrontAddress: "0x0000000000000000000000000000000000000001",
        startBlock: 0n,
        chunkSize: 0n,
      }),
    ).rejects.toThrow(/chunkSize/);
  });

  it("serves the market read API", async () => {
    const repo = new InMemoryRepository();
    await repo.upsertMarketListing({
      listingId: "1", collection: COLLECTION, tokenId: "7", seller: SELLER,
      price: "900", paymentToken: ZERO, active: true, blockNumber: "5", txHash: "0x1",
    });
    const server = createApi(repo);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no port");
    const baseUrl = `http://127.0.0.1:${address.port}`;
    const listings = await (await fetch(`${baseUrl}/market/listings`)).json();
    expect(listings).toHaveLength(1);
    expect(listings[0].seller).toBe(SELLER);
    expect(await (await fetch(`${baseUrl}/market/offers`)).json()).toEqual([]);
    expect(await (await fetch(`${baseUrl}/market/sales`)).json()).toEqual([]);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
});

describe("parseConfig", () => {
  const env = {
    DATABASE_URL: "postgres://pluco:pluco@localhost:5432/pluco",
    STOREFRONT_ADDRESS: "0x0000000000000000000000000000000000000001",
  };

  it("parses defaults and the optional marketplace address", () => {
    const config = parseConfig(env);
    expect(config.marketplaceAddress).toBeUndefined();
    expect(config.chunkSize).toBe(2000n);
    expect(config.port).toBe(8787);
    const withMarket = parseConfig({ ...env, MARKETPLACE_ADDRESS: "0x0000000000000000000000000000000000000002" });
    expect(withMarket.marketplaceAddress).toBe("0x0000000000000000000000000000000000000002");
  });

  it("rejects bad addresses, chunk sizes and ports by variable name", () => {
    expect(() => parseConfig({ ...env, STOREFRONT_ADDRESS: "0x1234" })).toThrow(/STOREFRONT_ADDRESS/);
    expect(() => parseConfig({ ...env, MARKETPLACE_ADDRESS: "nope" })).toThrow(/MARKETPLACE_ADDRESS/);
    expect(() => parseConfig({ ...env, CHUNK_SIZE: "0" })).toThrow(/CHUNK_SIZE/);
    expect(() => parseConfig({ ...env, START_BLOCK: "-1" })).toThrow(/START_BLOCK/);
    expect(() => parseConfig({ ...env, PORT: "70000" })).toThrow(/PORT/);
    expect(() => parseConfig({ STOREFRONT_ADDRESS: env.STOREFRONT_ADDRESS })).toThrow(/DATABASE_URL/);
  });
});
