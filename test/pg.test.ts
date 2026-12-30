import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";
import { PgRepository } from "../src/repository.js";

const databaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!databaseUrl)("PgRepository", () => {
  let pool: Pool;
  let repo: PgRepository;

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl });
    repo = new PgRepository(pool);
    await repo.migrate();
    await pool.query("TRUNCATE ranges, pieces, transfers, sales, sync_state, market_listings, market_offers, market_sales, contract_events, collection_tokens, collection_transfers, collections RESTART IDENTITY");
  });

  afterAll(async () => {
    await pool?.query("TRUNCATE ranges, pieces, transfers, sales, sync_state, market_listings, market_offers, market_sales, contract_events, collection_tokens, collection_transfers, collections RESTART IDENTITY");
    await pool?.end();
  });

  it("persists ranges, pieces and sales", async () => {
    await repo.upsertRange({
      rangeId: "1",
      voucherHash: "0x" + "aa".repeat(32),
      creator: "0xcreator",
      buyer: null,
      rangeStart: "1",
      rangeEnd: "2",
      price: "100",
      expiresAt: "2000",
      blockNumber: "10",
      txHash: "0xrange",
    });
    await repo.recordMint({
      tokenId: "1",
      buyer: "0xbuyer",
      creator: "0xcreator",
      price: "100",
      fee: "2",
      blockNumber: "11",
      txHash: "0xmint",
      logIndex: 0,
    });
    await repo.recordSale({
      voucherHash: "0x" + "aa".repeat(32),
      rangeId: "1",
      tokenId: "1",
      buyer: "0xbuyer",
      creator: "0xcreator",
      price: "100",
      fee: "2",
      blockNumber: "11",
      txHash: "0xmint",
      logIndex: 0,
    });
    await repo.setCursor(11n);

    expect(await repo.getCursor()).toBe(11n);
    expect((await repo.getPiece("1"))?.creator).toBe("0xcreator");
    expect((await repo.getSalesByCreator("0xCREATOR")).length).toBe(1);
    expect((await repo.getListings()).length).toBe(1);
  });

  it("persists marketplace listings, offers, sales and contract events", async () => {
    await repo.upsertMarketListing({
      listingId: "1", collection: "0xcollection", tokenId: "7", seller: "0xseller",
      price: "900", paymentToken: "0x0000000000000000000000000000000000000000",
      active: true, blockNumber: "12", txHash: "0xlist",
    });
    await repo.recordMarketSale({
      kind: "sold", listingId: "1", offerId: null, collection: null, tokenId: null,
      seller: null, buyer: "0xbuyer", price: "900", royalty: "45", fee: "22",
      paymentToken: "0x0000000000000000000000000000000000000000",
      blockNumber: "13", txHash: "0xsold", logIndex: 0,
    });
    await repo.closeMarketListing("1", "13", "0xsold");
    await repo.recordContractEvent({
      source: "marketplace", eventName: "FeeSet", address: "0xmarket",
      args: { feeBps: "250" }, blockNumber: "13", txHash: "0xsold", logIndex: 1,
    });
    expect(await repo.getMarketListings()).toEqual([]);
    const sales = await repo.getMarketSales();
    expect(sales).toHaveLength(1);
    expect(sales[0].collection).toBe("0xcollection");
    expect(sales[0].seller).toBe("0xseller");
    expect(sales[0].tokenId).toBe("7");
  });

  it("persists collections, per-collection cursors and secondary-sale owners", async () => {
    const collection = "0x00000000000000000000000000000000000000aa";
    await repo.ensureCollection({
      address: collection, creator: "0xartist", name: "Sovereigns", category: "art",
      source: "registry", discoveredBlock: "20", startBlock: "10",
    });
    await repo.recordCollectionTransfer({
      collection, tokenId: "1", from: "0x0000000000000000000000000000000000000000", to: "0xalice",
      blockNumber: "21", txHash: "0xmint1", logIndex: 0,
    });
    await repo.recordCollectionTransfer({
      collection, tokenId: "1", from: "0xalice", to: "0xbob",
      blockNumber: "25", txHash: "0xsale1", logIndex: 1,
    });
    // Older replay cannot overwrite the secondary-sale owner; duplicates dedupe.
    await repo.recordCollectionTransfer({
      collection, tokenId: "1", from: "0x0000000000000000000000000000000000000000", to: "0xalice",
      blockNumber: "21", txHash: "0xmint1", logIndex: 0,
    });
    await repo.setCollectionCursor(collection, 30n);
    await repo.setCollectionCursor(collection, 29n); // cursor only advances

    const collections = await repo.getCollections();
    expect(collections).toHaveLength(1);
    expect(collections[0]).toMatchObject({ name: "Sovereigns", source: "registry", lastIndexedBlock: "30" });
    expect((await repo.getCollectionToken(collection, "1"))?.owner).toBe("0xbob");
    expect(await repo.getCollectionTokens(collection)).toHaveLength(1);

    // Reorg removal of the sale reverts owner to the minter.
    await repo.revertCollectionTransfer("0xsale1", 1);
    expect((await repo.getCollectionToken(collection, "1"))?.owner).toBe("0xalice");
  });
});
