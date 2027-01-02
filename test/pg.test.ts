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
    await pool.query("TRUNCATE invalidated_vouchers, ranges, pieces, transfers, sales, sync_state, market_listings, market_offers, market_sales, contract_events, collection_1155_balances, collection_1155_transfers, collection_tokens, collection_transfers, collections RESTART IDENTITY");
  });

  afterAll(async () => {
    await pool?.query("TRUNCATE invalidated_vouchers, ranges, pieces, transfers, sales, sync_state, market_listings, market_offers, market_sales, contract_events, collection_1155_balances, collection_1155_transfers, collection_tokens, collection_transfers, collections RESTART IDENTITY");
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
    // RangeReserved buyer (core 9a7c378): replay backfills the null buyer.
    await repo.upsertRange({
      rangeId: "1",
      voucherHash: "0x" + "aa".repeat(32),
      creator: "0xcreator",
      buyer: "0xbuyer",
      rangeStart: "1",
      rangeEnd: "2",
      price: "100",
      expiresAt: "2000",
      blockNumber: "10",
      txHash: "0xrange",
    });
    expect((await repo.getListings())[0].buyer).toBe("0xbuyer");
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

  it("persists ERC-1155 balances with dedupe, batch entries and reorg revert", async () => {
    const collection = "0x00000000000000000000000000000000000000bb";
    const zero = "0x0000000000000000000000000000000000000000";
    const alice = "0x00000000000000000000000000000000000000a1";
    const bob = "0x00000000000000000000000000000000000000b2";
    const mint = (tokenId: string, value: string, batchIndex: number) => ({
      collection, operator: alice, tokenId, from: zero, to: alice, value,
      blockNumber: "40", txHash: "0x1155mint", logIndex: 3, batchIndex,
    });
    await repo.recordCollection1155Transfer(mint("1", "10", 0));
    await repo.recordCollection1155Transfer(mint("2", "8", 1));
    await repo.recordCollection1155Transfer(mint("1", "10", 0)); // replay dedupes
    await repo.recordCollection1155Transfer({
      collection, operator: alice, tokenId: "1", from: alice, to: bob, value: "4",
      blockNumber: "41", txHash: "0x1155sale", logIndex: 0, batchIndex: 0,
    });

    const collections = await repo.getCollections();
    expect(collections.find((c) => c.address === collection)?.standard).toBe("erc1155");
    expect((await repo.getCollection1155Balance(collection, "1", alice))?.balance).toBe("6");
    expect((await repo.getCollection1155Balance(collection, "1", bob))?.balance).toBe("4");
    expect((await repo.getCollection1155Balances(collection)).map((b) => [b.tokenId, b.owner, b.balance])).toEqual([
      ["1", alice, "6"],
      ["1", bob, "4"],
      ["2", alice, "8"],
    ]);

    // Reorg removes the sale, then the whole mint batch log.
    await repo.revertCollection1155Transfer("0x1155sale", 0);
    expect((await repo.getCollection1155Balance(collection, "1", alice))?.balance).toBe("10");
    expect(await repo.getCollection1155Balance(collection, "1", bob)).toBeNull();
    await repo.revertCollection1155Transfer("0x1155mint", 3);
    expect(await repo.getCollection1155Balances(collection)).toEqual([]);
    expect(await repo.getCollection1155Balance(collection, "1", alice)).toBeNull();
  });

  it("guards piece owners, attributes ranges by containment and orders same-block market events", async () => {
    const zero = "0x0000000000000000000000000000000000000000";
    // Transfer creates the piece before Mint (ERC-721 mint order); the mint
    // must still fill creator + containing range, and replays must not
    // revert a later secondary-sale owner.
    await repo.recordTransfer({ tokenId: "50", from: zero, to: "0xalice", blockNumber: "50", txHash: "0xpm", logIndex: 0 });
    await repo.recordMint({ tokenId: "50", buyer: "0xalice", creator: "0xcreator", price: "1", fee: "0", blockNumber: "50", txHash: "0xpm", logIndex: 2 });
    expect((await repo.getPiece("50"))?.creator).toBe("0xcreator");
    await repo.recordTransfer({ tokenId: "50", from: "0xalice", to: "0xbob", blockNumber: "52", txHash: "0xps", logIndex: 0 });
    await repo.recordTransfer({ tokenId: "50", from: zero, to: "0xalice", blockNumber: "50", txHash: "0xpm", logIndex: 0 });
    await repo.recordMint({ tokenId: "50", buyer: "0xalice", creator: "0xcreator", price: "1", fee: "0", blockNumber: "50", txHash: "0xpm", logIndex: 2 });
    expect((await repo.getPiece("50"))?.owner).toBe("0xbob");

    // Same-block Listed replay cannot resurrect after Delisted.
    await repo.upsertMarketListing({
      listingId: "50", collection: "0xcollection", tokenId: "7", seller: "0xseller", price: "9",
      paymentToken: zero, active: true, blockNumber: "60", txHash: "0xla", logIndex: 1,
    });
    await repo.closeMarketListing("50", "60", "0xld", 5);
    await repo.upsertMarketListing({
      listingId: "50", collection: "0xcollection", tokenId: "7", seller: "0xseller", price: "9",
      paymentToken: zero, active: true, blockNumber: "60", txHash: "0xla", logIndex: 1,
    });
    expect((await repo.getMarketListings()).find((l) => l.listingId === "50")).toBeUndefined();

    // Sale recorded before its listing is known gets enrichment backfilled.
    await repo.recordMarketSale({
      kind: "sold", listingId: "51", offerId: null, collection: null, tokenId: null, seller: null,
      buyer: "0xbuyer", price: "9", royalty: "0", fee: "0", paymentToken: zero,
      blockNumber: "61", txHash: "0xsold51", logIndex: 0,
    });
    await repo.upsertMarketListing({
      listingId: "51", collection: "0xcollection", tokenId: "8", seller: "0xseller", price: "9",
      paymentToken: zero, active: true, blockNumber: "59", txHash: "0xl51", logIndex: 0,
    });
    const sale = (await repo.getMarketSales()).find((s) => s.listingId === "51");
    expect(sale).toMatchObject({ collection: "0xcollection", tokenId: "8", seller: "0xseller" });

    // Pagination bounds list reads.
    expect(await repo.getMarketSales({ limit: 1 })).toHaveLength(1);
    expect(await repo.getCollections({ limit: 1, offset: 1 })).toHaveLength(1);

    // Artist change overwrites creator; config source upgrades to registry.
    const collection = "0x00000000000000000000000000000000000000cc";
    await repo.ensureCollection({ address: collection, creator: null, name: null, category: null, source: "config", discoveredBlock: "70", startBlock: "70" });
    await repo.ensureCollection({ address: collection, creator: "0xalice", name: "S", category: "art", source: "registry", discoveredBlock: "71", startBlock: "70" });
    await repo.ensureCollection({ address: collection, creator: "0xbob", name: null, category: null, source: "registry", discoveredBlock: "72", startBlock: "70", updateCreator: true });
    const row = (await repo.getCollections()).find((c) => c.address === collection);
    expect(row).toMatchObject({ creator: "0xbob", source: "registry", name: "S" });

    // setNameCategory re-read (core 9a7c378): updateMetadata overwrites
    // name/category (empty category included) and metadata_uri.
    await repo.ensureCollection({
      address: collection, creator: "0xbob", name: "Renamed", category: "", metadataUri: "ipfs://meta",
      source: "registry", discoveredBlock: "73", startBlock: "70", updateMetadata: true,
    });
    const renamed = (await repo.getCollections()).find((c) => c.address === collection);
    expect(renamed).toMatchObject({ name: "Renamed", category: "", metadataUri: "ipfs://meta" });

    // Migration is idempotent under repeat calls.
    await repo.migrate();
  });

  it("cursor is forward-only and voucher invalidation tombstones", async () => {
    await repo.setCursor(100n);
    await repo.setCursor(90n);
    expect(await repo.getCursor()).toBe(100n);
    const hash = "0x" + "cd".repeat(32);
    await repo.invalidateVoucher(hash);
    await repo.upsertRange({
      rangeId: "99", voucherHash: hash, creator: "0xcreator", buyer: null,
      rangeStart: "990", rangeEnd: "991", price: "1", expiresAt: "2000",
      blockNumber: "95", txHash: "0xrange99",
    });
    expect((await repo.getListings()).find((l) => l.rangeId === "99")?.invalidated).toBe(true);
  });
  it("hides expired offers and placeholder listings; tombstone stays authoritative", async () => {
    const zero = "0x0000000000000000000000000000000000000000";
    const future = String(Math.floor(Date.now() / 1000) + 3600);
    await repo.upsertMarketOffer({
      offerId: "900", collection: "0xcollection", tokenId: "7", bidder: "0xalice", amount: "5",
      paymentToken: zero, expiresAt: "1000", status: "active", blockNumber: "110", txHash: "0xo900", logIndex: 0,
    });
    await repo.upsertMarketOffer({
      offerId: "901", collection: "0xcollection", tokenId: "7", bidder: "0xalice", amount: "5",
      paymentToken: zero, expiresAt: future, status: "active", blockNumber: "110", txHash: "0xo901", logIndex: 1,
    });
    expect((await repo.getMarketOffers()).map((o) => o.offerId)).toContain("901");
    expect((await repo.getMarketOffers()).map((o) => o.offerId)).not.toContain("900");

    await repo.updateMarketListingPrice("900", "10", zero, "111", "0xp900", 0);
    expect((await repo.getMarketListings()).map((l) => l.listingId)).not.toContain("900");
    await repo.upsertMarketListing({
      listingId: "900", collection: "0xcollection", tokenId: "7", seller: "0xalice", price: "9",
      paymentToken: zero, active: true, blockNumber: "109", txHash: "0xl900", logIndex: 0,
    });
    expect((await repo.getMarketListings()).map((l) => l.listingId)).toContain("900");

    // Simulate the overlapping-run race where ranges.invalidated missed
    // the update: the tombstone row alone must still invalidate on read.
    const hash = "0x" + "ef".repeat(32);
    await repo.upsertRange({
      rangeId: "900", voucherHash: hash, creator: "0xcreator", buyer: null,
      rangeStart: "9000", rangeEnd: "9001", price: "1", expiresAt: future,
      blockNumber: "112", txHash: "0xrange900",
    });
    await repo.invalidateVoucher(hash);
    await pool.query("UPDATE ranges SET invalidated = FALSE WHERE range_id = 900");
    expect((await repo.getListings()).find((l) => l.rangeId === "900")?.invalidated).toBe(true);
    expect((await repo.getListings({ excludeInvalidated: true })).map((l) => l.rangeId)).not.toContain("900");

    await repo.upsertRange({
      rangeId: "901", voucherHash: "0x" + "ab".repeat(32), creator: "0xcreator", buyer: null,
      rangeStart: "9010", rangeEnd: "9011", price: "1", expiresAt: "1000",
      blockNumber: "112", txHash: "0xrange901",
    });
    expect((await repo.getListings({ excludeExpired: true })).map((l) => l.rangeId)).not.toContain("901");
    expect((await repo.getListings()).map((l) => l.rangeId)).toContain("901");
  });

});
