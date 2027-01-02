import type { Pool } from "pg";
import { INIT_SQL } from "./schema.js";
import type {
  Collection1155Balance,
  Collection1155TransferRecord,
  CollectionRecord,
  CollectionToken,
  CollectionTransferRecord,
  ContractEventRecord,
  EnsureCollectionRecord,
  Listing,
  MarketListingRecord,
  MarketOfferRecord,
  MarketOfferStatus,
  MarketSaleRecord,
  MintRecord,
  PageOptions,
  Piece,
  RangeRecord,
  Repository,
  SaleRecord,
  TransferRecord,
} from "./types.js";

function validatePage(page?: PageOptions, defaultLimit?: number): { limit?: number; offset: number } {
  const limit = page?.limit ?? defaultLimit;
  const offset = page?.offset ?? 0;
  for (const [name, value] of [["limit", limit], ["offset", offset]] as const) {
    if (value !== undefined && (!Number.isSafeInteger(value) || value < 0 || (name === "limit" && value === 0))) {
      throw new Error(`Invalid page ${name}: expected a positive integer`);
    }
  }
  return { limit, offset };
}

/** Validated LIMIT/OFFSET clause; page values are checked integers, never raw input. */
function pageClause(page?: PageOptions, defaultLimit?: number): string {
  const { limit, offset } = validatePage(page, defaultLimit);
  return `${limit === undefined ? "" : ` LIMIT ${limit}`}${offset > 0 ? ` OFFSET ${offset}` : ""}`;
}

function slicePage<T>(rows: T[], page?: PageOptions, defaultLimit?: number): T[] {
  // Same validation as the Postgres path: a negative offset must throw,
  // not silently slice from the end of the array.
  const { limit, offset } = validatePage(page, defaultLimit);
  return limit === undefined ? rows.slice(offset) : rows.slice(offset, offset + limit);
}

/** Current unix time in seconds, for expiry filters matching core semantics (expired when now > expiresAt). */
function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

/** True when the stored (blockNumber, logIndex) marker is strictly after the incoming event. */
function isAfter(existing: { blockNumber: string; logIndex?: number }, blockNumber: string, logIndex?: number): boolean {
  const block = BigInt(existing.blockNumber);
  const incoming = BigInt(blockNumber);
  return block > incoming || (block === incoming && (existing.logIndex ?? -1) > (logIndex ?? -1));
}

export class PgRepository implements Repository {
  constructor(private readonly pool: Pool) {}

  async migrate(): Promise<void> {
    // Serialize concurrent startups: CREATE TABLE IF NOT EXISTS can still
    // race on catalog inserts when two instances migrate at once.
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtext('pluco-indexer-migrate'))");
      await client.query(INIT_SQL);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async getCursor(): Promise<bigint | null> {
    const result = await this.pool.query<{ value: string }>(
      "SELECT value FROM sync_state WHERE key = 'last_indexed_block'",
    );
    return result.rows[0] ? BigInt(result.rows[0].value) : null;
  }

  async setCursor(block: bigint): Promise<void> {
    // Forward-only: an overlapping slower run finishing late must not
    // rewind the cursor and force a needless (RPC-burning) re-index.
    await this.pool.query(
      `INSERT INTO sync_state (key, value) VALUES ('last_indexed_block', $1)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value
       WHERE sync_state.value::numeric < EXCLUDED.value::numeric`,
      [block.toString()],
    );
  }

  async upsertRange(range: RangeRecord): Promise<void> {
    await this.pool.query(
      `INSERT INTO ranges (range_id, voucher_hash, creator, buyer, range_start, range_end, price, expires_at, invalidated, block_number, tx_hash)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8, EXISTS (SELECT 1 FROM invalidated_vouchers WHERE voucher_hash = $2),$9,$10)
       ON CONFLICT (range_id) DO UPDATE SET buyer = COALESCE(ranges.buyer, EXCLUDED.buyer),
         invalidated = ranges.invalidated OR EXISTS (SELECT 1 FROM invalidated_vouchers WHERE voucher_hash = ranges.voucher_hash)`,
      [
        range.rangeId,
        range.voucherHash,
        range.creator,
        range.buyer,
        range.rangeStart,
        range.rangeEnd,
        range.price,
        range.expiresAt,
        range.blockNumber,
        range.txHash,
      ],
    );
  }

  async invalidateVoucher(voucherHash: string): Promise<void> {
    await this.pool.query(
      "INSERT INTO invalidated_vouchers (voucher_hash) VALUES ($1) ON CONFLICT DO NOTHING",
      [voucherHash],
    );
    await this.pool.query("UPDATE ranges SET invalidated = TRUE WHERE voucher_hash = $1", [voucherHash]);
  }

  async recordTransfer(transfer: TransferRecord): Promise<void> {
    await this.pool.query(
      `INSERT INTO transfers (token_id, from_addr, to_addr, block_number, tx_hash, log_index)
       VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (tx_hash, log_index) DO NOTHING`,
      [transfer.tokenId, transfer.from, transfer.to, transfer.blockNumber, transfer.txHash, transfer.logIndex],
    );
    // Owner only moves forward in chain order: replaying an older transfer
    // (crash before cursor save, backfill) must not undo a newer owner.
    await this.pool.query(
      `INSERT INTO pieces (token_id, owner, updated_block, updated_log_index)
       VALUES ($1,$2,$3,$4)
       ON CONFLICT (token_id) DO UPDATE SET owner = EXCLUDED.owner,
         updated_block = EXCLUDED.updated_block, updated_log_index = EXCLUDED.updated_log_index
       WHERE pieces.updated_block IS NULL
          OR pieces.updated_block < EXCLUDED.updated_block
          OR (pieces.updated_block = EXCLUDED.updated_block
              AND COALESCE(pieces.updated_log_index, -1) < EXCLUDED.updated_log_index)`,
      [transfer.tokenId, transfer.to, transfer.blockNumber, transfer.logIndex],
    );
  }

  async recordMint(mint: MintRecord): Promise<void> {
    // Ranges are non-overlapping token-id intervals (PlucoStorefront.reserve
    // reverts on overlap), so the containing range is the exact attribution;
    // the creator's latest range would misattribute earlier-range mints.
    const range = await this.pool.query<{ range_id: string }>(
      `SELECT range_id FROM ranges
       WHERE lower(creator) = lower($1) AND range_start <= $2::numeric AND range_end >= $2::numeric
       ORDER BY range_id DESC LIMIT 1`,
      [mint.creator, mint.tokenId],
    );
    await this.pool.query(
      `INSERT INTO pieces (token_id, creator, owner, range_id, minted_block, mint_tx, updated_block, updated_log_index)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (token_id) DO UPDATE SET creator = EXCLUDED.creator,
         range_id = COALESCE(EXCLUDED.range_id, pieces.range_id),
         minted_block = EXCLUDED.minted_block, mint_tx = EXCLUDED.mint_tx,
         owner = CASE WHEN pieces.updated_block IS NULL
                        OR pieces.updated_block < EXCLUDED.updated_block
                        OR (pieces.updated_block = EXCLUDED.updated_block
                            AND COALESCE(pieces.updated_log_index, -1) <= EXCLUDED.updated_log_index)
                      THEN EXCLUDED.owner ELSE pieces.owner END,
         updated_block = CASE WHEN pieces.updated_block IS NULL
                        OR pieces.updated_block < EXCLUDED.updated_block
                        OR (pieces.updated_block = EXCLUDED.updated_block
                            AND COALESCE(pieces.updated_log_index, -1) <= EXCLUDED.updated_log_index)
                      THEN EXCLUDED.updated_block ELSE pieces.updated_block END,
         updated_log_index = CASE WHEN pieces.updated_block IS NULL
                        OR pieces.updated_block < EXCLUDED.updated_block
                        OR (pieces.updated_block = EXCLUDED.updated_block
                            AND COALESCE(pieces.updated_log_index, -1) <= EXCLUDED.updated_log_index)
                      THEN EXCLUDED.updated_log_index ELSE pieces.updated_log_index END`,
      [
        mint.tokenId,
        mint.creator,
        mint.buyer,
        range.rows[0]?.range_id ?? null,
        mint.blockNumber,
        mint.txHash,
        mint.blockNumber,
        mint.logIndex,
      ],
    );
  }

  async recordSale(sale: SaleRecord): Promise<void> {
    await this.pool.query(
      `INSERT INTO sales (voucher_hash, range_id, token_id, buyer, creator, price, fee, block_number, tx_hash, log_index)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (tx_hash, log_index) DO NOTHING`,
      [
        sale.voucherHash,
        sale.rangeId,
        sale.tokenId,
        sale.buyer,
        sale.creator,
        sale.price,
        sale.fee,
        sale.blockNumber,
        sale.txHash,
        sale.logIndex,
      ],
    );
    // VoucherRedeemed carries the exact rangeId; fill it (and creator) on the
    // piece when the range row is indexed, so the pieces FK cannot fail when
    // indexing started after the reservation.
    await this.pool.query(
      `UPDATE pieces SET range_id = COALESCE(pieces.range_id, (SELECT range_id FROM ranges WHERE range_id = $2)),
         creator = COALESCE(pieces.creator, $3)
       WHERE token_id = $1`,
      [sale.tokenId, sale.rangeId, sale.creator],
    );
  }

  async getPiece(tokenId: string): Promise<Piece | null> {
    const result = await this.pool.query(
      "SELECT token_id AS \"tokenId\", creator, owner, token_uri AS \"tokenUri\", range_id AS \"rangeId\", minted_block AS \"mintedBlock\", mint_tx AS \"mintTx\" FROM pieces WHERE token_id = $1",
      [tokenId],
    );
    return (result.rows[0] as Piece | undefined) ?? null;
  }

  async getSalesByCreator(creator: string, page?: PageOptions): Promise<SaleRecord[]> {
    const result = await this.pool.query(
      `SELECT voucher_hash AS "voucherHash", range_id AS "rangeId", token_id AS "tokenId", buyer, creator, price, fee, block_number AS "blockNumber", tx_hash AS "txHash", log_index AS "logIndex" FROM sales WHERE lower(creator) = lower($1) ORDER BY block_number DESC, log_index DESC${pageClause(page)}`,
      [creator],
    );
    return result.rows as SaleRecord[];
  }

  async getListings(page?: PageOptions & { excludeInvalidated?: boolean; excludeExpired?: boolean }): Promise<Listing[]> {
    // The tombstone table is authoritative for invalidation: an
    // overlapping run can interleave upsertRange/invalidateVoucher so the
    // ranges.invalidated flag misses the update, but the tombstone row
    // itself is never missed by this read.
    const conditions: string[] = [];
    const params: number[] = [];
    if (page?.excludeInvalidated) {
      conditions.push("NOT ranges.invalidated AND NOT EXISTS (SELECT 1 FROM invalidated_vouchers WHERE voucher_hash = ranges.voucher_hash)");
    }
    if (page?.excludeExpired) {
      params.push(nowSeconds());
      conditions.push(`ranges.expires_at >= $${params.length}`);
    }
    const result = await this.pool.query(
      `SELECT range_id AS "rangeId", voucher_hash AS "voucherHash", creator, buyer, range_start AS "rangeStart", range_end AS "rangeEnd", price, expires_at AS "expiresAt",
              (ranges.invalidated OR EXISTS (SELECT 1 FROM invalidated_vouchers WHERE voucher_hash = ranges.voucher_hash)) AS invalidated
       FROM ranges${conditions.length ? ` WHERE ${conditions.join(" AND ")}` : ""} ORDER BY range_id DESC${pageClause(page)}`,
      params,
    );
    return result.rows as Listing[];
  }
  async upsertMarketListing(listing: MarketListingRecord): Promise<void> {
    // Chain-order tuple guard (block, logIndex): a replayed Listed from the
    // same block as a later Delisted must not resurrect the listing, while a
    // Listed arriving after its Delisted placeholder still fills the fields
    // the placeholder lacks without reactivating it.
    await this.pool.query(
      `INSERT INTO market_listings (listing_id, collection, token_id, seller, price, payment_token, active, block_number, tx_hash, log_index)
       VALUES ($1,$2,$3,$4,$5,$6,TRUE,$7,$8,$9)
       ON CONFLICT (listing_id) DO UPDATE SET
         collection = COALESCE(market_listings.collection, EXCLUDED.collection),
         token_id = COALESCE(market_listings.token_id, EXCLUDED.token_id),
         seller = COALESCE(market_listings.seller, EXCLUDED.seller),
         price = CASE WHEN (market_listings.block_number < EXCLUDED.block_number
                         OR (market_listings.block_number = EXCLUDED.block_number
                             AND COALESCE(market_listings.log_index, -1) <= COALESCE(EXCLUDED.log_index, -1)))
                      THEN EXCLUDED.price ELSE market_listings.price END,
         payment_token = CASE WHEN (market_listings.block_number < EXCLUDED.block_number
                         OR (market_listings.block_number = EXCLUDED.block_number
                             AND COALESCE(market_listings.log_index, -1) <= COALESCE(EXCLUDED.log_index, -1)))
                      THEN EXCLUDED.payment_token ELSE market_listings.payment_token END,
         active = CASE WHEN (market_listings.block_number < EXCLUDED.block_number
                         OR (market_listings.block_number = EXCLUDED.block_number
                             AND COALESCE(market_listings.log_index, -1) <= COALESCE(EXCLUDED.log_index, -1)))
                      THEN TRUE ELSE market_listings.active END,
         block_number = GREATEST(market_listings.block_number, EXCLUDED.block_number),
         tx_hash = CASE WHEN (market_listings.block_number < EXCLUDED.block_number
                         OR (market_listings.block_number = EXCLUDED.block_number
                             AND COALESCE(market_listings.log_index, -1) <= COALESCE(EXCLUDED.log_index, -1)))
                      THEN EXCLUDED.tx_hash ELSE market_listings.tx_hash END,
         log_index = CASE WHEN (market_listings.block_number < EXCLUDED.block_number
                         OR (market_listings.block_number = EXCLUDED.block_number
                             AND COALESCE(market_listings.log_index, -1) <= COALESCE(EXCLUDED.log_index, -1)))
                      THEN EXCLUDED.log_index ELSE market_listings.log_index END`,
      [listing.listingId, listing.collection, listing.tokenId, listing.seller, listing.price, listing.paymentToken, listing.blockNumber, listing.txHash, listing.logIndex ?? null],
    );
    // Backfill sale rows recorded before this listing was known.
    await this.pool.query(
      `UPDATE market_sales SET collection = COALESCE(collection, $2), token_id = COALESCE(token_id, $3),
         seller = COALESCE(seller, $4)
       WHERE listing_id = $1 AND (collection IS NULL OR token_id IS NULL OR seller IS NULL)`,
      [listing.listingId, listing.collection, listing.tokenId, listing.seller],
    );
  }

  async updateMarketListingPrice(listingId: string, price: string, paymentToken: string, blockNumber: string, txHash: string, logIndex?: number): Promise<void> {
    await this.pool.query(
      `INSERT INTO market_listings (listing_id, price, payment_token, active, block_number, tx_hash, log_index)
       VALUES ($1,$2,$3,TRUE,$4,$5,$6)
       ON CONFLICT (listing_id) DO UPDATE SET price = EXCLUDED.price, payment_token = EXCLUDED.payment_token,
         block_number = EXCLUDED.block_number, tx_hash = EXCLUDED.tx_hash, log_index = EXCLUDED.log_index
       WHERE market_listings.block_number < EXCLUDED.block_number
          OR (market_listings.block_number = EXCLUDED.block_number
              AND COALESCE(market_listings.log_index, -1) <= COALESCE(EXCLUDED.log_index, -1))`,
      [listingId, price, paymentToken, blockNumber, txHash, logIndex ?? null],
    );
  }

  async closeMarketListing(listingId: string, blockNumber: string, txHash: string, logIndex?: number): Promise<void> {
    await this.pool.query(
      `INSERT INTO market_listings (listing_id, active, block_number, tx_hash, log_index)
       VALUES ($1,FALSE,$2,$3,$4)
       ON CONFLICT (listing_id) DO UPDATE SET active = FALSE,
         block_number = EXCLUDED.block_number, tx_hash = EXCLUDED.tx_hash, log_index = EXCLUDED.log_index
       WHERE market_listings.block_number < EXCLUDED.block_number
          OR (market_listings.block_number = EXCLUDED.block_number
              AND COALESCE(market_listings.log_index, -1) <= COALESCE(EXCLUDED.log_index, -1))`,
      [listingId, blockNumber, txHash, logIndex ?? null],
    );
  }

  async upsertMarketOffer(offer: MarketOfferRecord): Promise<void> {
    await this.pool.query(
      `INSERT INTO market_offers (offer_id, collection, token_id, bidder, amount, payment_token, expires_at, status, block_number, tx_hash, log_index)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'active',$8,$9,$10)
       ON CONFLICT (offer_id) DO UPDATE SET
         collection = COALESCE(market_offers.collection, EXCLUDED.collection),
         token_id = COALESCE(market_offers.token_id, EXCLUDED.token_id),
         bidder = COALESCE(market_offers.bidder, EXCLUDED.bidder),
         amount = CASE WHEN (market_offers.block_number < EXCLUDED.block_number
                         OR (market_offers.block_number = EXCLUDED.block_number
                             AND COALESCE(market_offers.log_index, -1) <= COALESCE(EXCLUDED.log_index, -1)))
                      THEN EXCLUDED.amount ELSE market_offers.amount END,
         payment_token = CASE WHEN (market_offers.block_number < EXCLUDED.block_number
                         OR (market_offers.block_number = EXCLUDED.block_number
                             AND COALESCE(market_offers.log_index, -1) <= COALESCE(EXCLUDED.log_index, -1)))
                      THEN EXCLUDED.payment_token ELSE market_offers.payment_token END,
         expires_at = CASE WHEN (market_offers.block_number < EXCLUDED.block_number
                         OR (market_offers.block_number = EXCLUDED.block_number
                             AND COALESCE(market_offers.log_index, -1) <= COALESCE(EXCLUDED.log_index, -1)))
                      THEN EXCLUDED.expires_at ELSE market_offers.expires_at END,
         status = CASE WHEN (market_offers.block_number < EXCLUDED.block_number
                         OR (market_offers.block_number = EXCLUDED.block_number
                             AND COALESCE(market_offers.log_index, -1) <= COALESCE(EXCLUDED.log_index, -1)))
                      THEN 'active' ELSE market_offers.status END,
         block_number = GREATEST(market_offers.block_number, EXCLUDED.block_number),
         tx_hash = CASE WHEN (market_offers.block_number < EXCLUDED.block_number
                         OR (market_offers.block_number = EXCLUDED.block_number
                             AND COALESCE(market_offers.log_index, -1) <= COALESCE(EXCLUDED.log_index, -1)))
                      THEN EXCLUDED.tx_hash ELSE market_offers.tx_hash END,
         log_index = CASE WHEN (market_offers.block_number < EXCLUDED.block_number
                         OR (market_offers.block_number = EXCLUDED.block_number
                             AND COALESCE(market_offers.log_index, -1) <= COALESCE(EXCLUDED.log_index, -1)))
                      THEN EXCLUDED.log_index ELSE market_offers.log_index END`,
      [offer.offerId, offer.collection, offer.tokenId, offer.bidder, offer.amount, offer.paymentToken, offer.expiresAt, offer.blockNumber, offer.txHash, offer.logIndex ?? null],
    );
    await this.pool.query(
      `UPDATE market_sales SET collection = COALESCE(collection, $2), token_id = COALESCE(token_id, $3),
         buyer = COALESCE(buyer, $4)
       WHERE offer_id = $1 AND (collection IS NULL OR token_id IS NULL OR buyer IS NULL)`,
      [offer.offerId, offer.collection, offer.tokenId, offer.bidder],
    );
  }

  async closeMarketOffer(offerId: string, status: Exclude<MarketOfferStatus, "active">, blockNumber: string, txHash: string, logIndex?: number): Promise<void> {
    await this.pool.query(
      `INSERT INTO market_offers (offer_id, status, block_number, tx_hash, log_index)
       VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (offer_id) DO UPDATE SET status = EXCLUDED.status,
         block_number = EXCLUDED.block_number, tx_hash = EXCLUDED.tx_hash, log_index = EXCLUDED.log_index
       WHERE market_offers.block_number < EXCLUDED.block_number
          OR (market_offers.block_number = EXCLUDED.block_number
              AND COALESCE(market_offers.log_index, -1) <= COALESCE(EXCLUDED.log_index, -1))`,
      [offerId, status, blockNumber, txHash, logIndex ?? null],
    );
  }

  async recordMarketSale(sale: MarketSaleRecord): Promise<void> {
    // Enrich fields the event itself does not carry from the indexed
    // listing (Sold) or offer (OfferAccepted) row, when we have it.
    let { collection, tokenId, seller, buyer } = sale;
    if (sale.listingId !== null && (collection === null || tokenId === null || seller === null)) {
      const row = await this.pool.query<{ collection: string | null; token_id: string | null; seller: string | null }>(
        "SELECT collection, token_id, seller FROM market_listings WHERE listing_id = $1",
        [sale.listingId],
      );
      collection = collection ?? row.rows[0]?.collection ?? null;
      tokenId = tokenId ?? row.rows[0]?.token_id ?? null;
      seller = seller ?? row.rows[0]?.seller ?? null;
    }
    if (sale.offerId !== null && (collection === null || tokenId === null || buyer === null)) {
      const row = await this.pool.query<{ collection: string | null; token_id: string | null; bidder: string | null }>(
        "SELECT collection, token_id, bidder FROM market_offers WHERE offer_id = $1",
        [sale.offerId],
      );
      collection = collection ?? row.rows[0]?.collection ?? null;
      tokenId = tokenId ?? row.rows[0]?.token_id ?? null;
      buyer = buyer ?? row.rows[0]?.bidder ?? null;
    }
    await this.pool.query(
      `INSERT INTO market_sales (kind, listing_id, offer_id, collection, token_id, seller, buyer, price, royalty, fee, payment_token, block_number, tx_hash, log_index)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) ON CONFLICT (tx_hash, log_index) DO NOTHING`,
      [sale.kind, sale.listingId, sale.offerId, collection, tokenId, seller, buyer, sale.price, sale.royalty, sale.fee, sale.paymentToken, sale.blockNumber, sale.txHash, sale.logIndex],
    );
  }

  async recordContractEvent(event: ContractEventRecord): Promise<void> {
    await this.pool.query(
      `INSERT INTO contract_events (source, event_name, address, args, block_number, tx_hash, log_index)
       VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7) ON CONFLICT (tx_hash, log_index) DO NOTHING`,
      [event.source, event.eventName, event.address, JSON.stringify(event.args), event.blockNumber, event.txHash, event.logIndex],
    );
  }

  async getMarketListings(page?: PageOptions): Promise<MarketListingRecord[]> {
    // collection IS NOT NULL hides PriceUpdated placeholders (partial
    // start) until their Listed event fills the row; a real listing
    // always carries its collection.
    const result = await this.pool.query(
      `SELECT listing_id AS "listingId", collection, token_id AS "tokenId", seller, price,
              payment_token AS "paymentToken", active, block_number AS "blockNumber", tx_hash AS "txHash", log_index AS "logIndex"
       FROM market_listings WHERE active AND collection IS NOT NULL ORDER BY listing_id DESC${pageClause(page)}`,
    );
    return result.rows as MarketListingRecord[];
  }

  async getMarketOffers(page?: PageOptions): Promise<MarketOfferRecord[]> {
    // acceptOffer reverts once block.timestamp > expiresAt, so an offer
    // past expiry is not active even before anyone emits OfferExpired.
    const result = await this.pool.query(
      `SELECT offer_id AS "offerId", collection, token_id AS "tokenId", bidder, amount,
              payment_token AS "paymentToken", expires_at AS "expiresAt", status,
              block_number AS "blockNumber", tx_hash AS "txHash", log_index AS "logIndex"
       FROM market_offers WHERE status = 'active' AND (expires_at IS NULL OR expires_at >= $1)
       ORDER BY offer_id DESC${pageClause(page)}`,
      [nowSeconds()],
    );
    return result.rows as MarketOfferRecord[];
  }

  async getMarketSales(page?: PageOptions): Promise<MarketSaleRecord[]> {
    const result = await this.pool.query(
      `SELECT kind, listing_id AS "listingId", offer_id AS "offerId", collection, token_id AS "tokenId",
              seller, buyer, price, royalty, fee, payment_token AS "paymentToken",
              block_number AS "blockNumber", tx_hash AS "txHash", log_index AS "logIndex"
       FROM market_sales ORDER BY block_number DESC, log_index DESC${pageClause(page, 100)}`,
    );
    return result.rows as MarketSaleRecord[];
  }

  async ensureCollection(collection: EnsureCollectionRecord): Promise<void> {
    await this.pool.query(
      `INSERT INTO collections (address, creator, name, category, metadata_uri, source, active, discovered_block, last_indexed_block)
       VALUES (lower($1),$2,$3,$4,$9,$5,TRUE,$6,$7::numeric - 1)
       ON CONFLICT (address) DO UPDATE SET
         creator = CASE WHEN $8 AND EXCLUDED.creator IS NOT NULL THEN EXCLUDED.creator
                        ELSE COALESCE(collections.creator, EXCLUDED.creator) END,
         name = CASE WHEN $10 AND EXCLUDED.name IS NOT NULL THEN EXCLUDED.name
                     ELSE COALESCE(collections.name, EXCLUDED.name) END,
         category = CASE WHEN $10 AND EXCLUDED.category IS NOT NULL THEN EXCLUDED.category
                         ELSE COALESCE(collections.category, EXCLUDED.category) END,
         metadata_uri = CASE WHEN $10 AND EXCLUDED.metadata_uri IS NOT NULL THEN EXCLUDED.metadata_uri
                             ELSE COALESCE(collections.metadata_uri, EXCLUDED.metadata_uri) END,
         source = CASE WHEN collections.source = 'config' AND EXCLUDED.source <> 'config'
                       THEN EXCLUDED.source ELSE collections.source END`,
      [collection.address, collection.creator, collection.name, collection.category, collection.source, collection.discoveredBlock, collection.startBlock, collection.updateCreator === true, collection.metadataUri ?? null, collection.updateMetadata === true],
    );
  }

  async setCollectionActive(address: string, active: boolean): Promise<void> {
    await this.pool.query("UPDATE collections SET active = $2 WHERE address = lower($1)", [address, active]);
  }

  async getCollections(page?: PageOptions): Promise<CollectionRecord[]> {
    const result = await this.pool.query(
      `SELECT address, creator, name, category, metadata_uri AS "metadataUri", source, standard, active,
              discovered_block AS "discoveredBlock", last_indexed_block AS "lastIndexedBlock"
       FROM collections ORDER BY discovered_block, address${pageClause(page)}`,
    );
    return result.rows as CollectionRecord[];
  }

  async setCollectionCursor(address: string, block: bigint): Promise<void> {
    await this.pool.query(
      `UPDATE collections SET last_indexed_block = $2
       WHERE address = lower($1) AND (last_indexed_block IS NULL OR last_indexed_block < $2)`,
      [address, block.toString()],
    );
  }

  async recordCollectionTransfer(transfer: CollectionTransferRecord): Promise<void> {
    await this.ensureCollection({
      address: transfer.collection, creator: null, name: null, category: null,
      source: "config", discoveredBlock: transfer.blockNumber, startBlock: transfer.blockNumber,
    });
    await this.pool.query(
      "UPDATE collections SET standard = 'erc721' WHERE address = lower($1) AND standard IS NULL",
      [transfer.collection],
    );
    await this.pool.query(
      `INSERT INTO collection_transfers (collection, token_id, from_addr, to_addr, block_number, tx_hash, log_index)
       VALUES (lower($1),$2,$3,$4,$5,$6,$7) ON CONFLICT (tx_hash, log_index) DO NOTHING`,
      [transfer.collection, transfer.tokenId, transfer.from, transfer.to, transfer.blockNumber, transfer.txHash, transfer.logIndex],
    );
    // Owner moves only forward in chain order, so replays/backfills of older
    // transfers cannot overwrite a newer secondary-sale owner.
    await this.pool.query(
      `INSERT INTO collection_tokens (collection, token_id, owner, updated_block, updated_log_index, tx_hash)
       VALUES (lower($1),$2,$3,$4,$5,$6)
       ON CONFLICT (collection, token_id) DO UPDATE SET owner = EXCLUDED.owner,
         updated_block = EXCLUDED.updated_block, updated_log_index = EXCLUDED.updated_log_index, tx_hash = EXCLUDED.tx_hash
       WHERE (collection_tokens.updated_block, collection_tokens.updated_log_index)
           < (EXCLUDED.updated_block, EXCLUDED.updated_log_index)`,
      [transfer.collection, transfer.tokenId, transfer.to, transfer.blockNumber, transfer.logIndex, transfer.txHash],
    );
  }

  async revertCollectionTransfer(txHash: string, logIndex: number): Promise<void> {
    const removed = await this.pool.query<{ collection: string; token_id: string }>(
      "DELETE FROM collection_transfers WHERE tx_hash = $1 AND log_index = $2 RETURNING collection, token_id",
      [txHash, logIndex],
    );
    const row = removed.rows[0];
    if (!row) return;
    const latest = await this.pool.query<{ to_addr: string; block_number: string; log_index: number; tx_hash: string }>(
      `SELECT to_addr, block_number, log_index, tx_hash FROM collection_transfers
       WHERE collection = $1 AND token_id = $2 ORDER BY block_number DESC, log_index DESC LIMIT 1`,
      [row.collection, row.token_id],
    );
    if (latest.rows[0]) {
      await this.pool.query(
        `INSERT INTO collection_tokens (collection, token_id, owner, updated_block, updated_log_index, tx_hash)
         VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (collection, token_id) DO UPDATE SET owner = EXCLUDED.owner,
           updated_block = EXCLUDED.updated_block, updated_log_index = EXCLUDED.updated_log_index, tx_hash = EXCLUDED.tx_hash`,
        [row.collection, row.token_id, latest.rows[0].to_addr, latest.rows[0].block_number, latest.rows[0].log_index, latest.rows[0].tx_hash],
      );
    } else {
      await this.pool.query("DELETE FROM collection_tokens WHERE collection = $1 AND token_id = $2", [row.collection, row.token_id]);
    }
  }

  async getCollectionToken(collection: string, tokenId: string): Promise<CollectionToken | null> {
    const result = await this.pool.query(
      `SELECT collection, token_id AS "tokenId", owner, updated_block AS "updatedBlock",
              updated_log_index AS "updatedLogIndex", tx_hash AS "txHash"
       FROM collection_tokens WHERE collection = lower($1) AND token_id = $2`,
      [collection, tokenId],
    );
    return (result.rows[0] as CollectionToken | undefined) ?? null;
  }

  async getCollectionTokens(collection: string, page?: PageOptions): Promise<CollectionToken[]> {
    const result = await this.pool.query(
      `SELECT collection, token_id AS "tokenId", owner, updated_block AS "updatedBlock",
              updated_log_index AS "updatedLogIndex", tx_hash AS "txHash"
       FROM collection_tokens WHERE collection = lower($1) ORDER BY token_id${pageClause(page)}`,
      [collection],
    );
    return result.rows as CollectionToken[];
  }

  async recordCollection1155Transfer(transfer: Collection1155TransferRecord): Promise<void> {
    await this.ensureCollection({
      address: transfer.collection, creator: null, name: null, category: null,
      source: "config", discoveredBlock: transfer.blockNumber, startBlock: transfer.blockNumber,
    });
    await this.pool.query(
      "UPDATE collections SET standard = 'erc1155' WHERE address = lower($1) AND standard IS NULL",
      [transfer.collection],
    );
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      // Dedupe first: balances move only when the transfer row is new, so
      // replays/re-polls can never double-count a movement.
      const inserted = await client.query(
        `INSERT INTO collection_1155_transfers
           (collection, operator, token_id, from_addr, to_addr, value, block_number, tx_hash, log_index, batch_index)
         VALUES (lower($1),$2,$3,$4,$5,$6,$7,$8,$9,$10)
         ON CONFLICT (tx_hash, log_index, batch_index) DO NOTHING RETURNING id`,
        [transfer.collection, transfer.operator, transfer.tokenId, transfer.from, transfer.to,
         transfer.value, transfer.blockNumber, transfer.txHash, transfer.logIndex, transfer.batchIndex],
      );
      if (inserted.rows[0]) {
        const zero = "0x0000000000000000000000000000000000000000";
        const applyDelta = async (owner: string, delta: string) => {
          if (owner.toLowerCase() === zero) return; // mint source / burn sink hold no balance
          await client.query(
            `INSERT INTO collection_1155_balances
               (collection, token_id, owner, balance, updated_block, updated_log_index, updated_batch_index, tx_hash)
             VALUES (lower($1),$2,lower($3),$4::numeric,$5,$6,$7,$8)
             ON CONFLICT (collection, token_id, owner) DO UPDATE SET
               balance = collection_1155_balances.balance + EXCLUDED.balance,
               updated_block = CASE WHEN (collection_1155_balances.updated_block, collection_1155_balances.updated_log_index, collection_1155_balances.updated_batch_index)
                   < (EXCLUDED.updated_block, EXCLUDED.updated_log_index, EXCLUDED.updated_batch_index)
                 THEN EXCLUDED.updated_block ELSE collection_1155_balances.updated_block END,
               updated_log_index = CASE WHEN (collection_1155_balances.updated_block, collection_1155_balances.updated_log_index, collection_1155_balances.updated_batch_index)
                   < (EXCLUDED.updated_block, EXCLUDED.updated_log_index, EXCLUDED.updated_batch_index)
                 THEN EXCLUDED.updated_log_index ELSE collection_1155_balances.updated_log_index END,
               updated_batch_index = CASE WHEN (collection_1155_balances.updated_block, collection_1155_balances.updated_log_index, collection_1155_balances.updated_batch_index)
                   < (EXCLUDED.updated_block, EXCLUDED.updated_log_index, EXCLUDED.updated_batch_index)
                 THEN EXCLUDED.updated_batch_index ELSE collection_1155_balances.updated_batch_index END,
               tx_hash = CASE WHEN (collection_1155_balances.updated_block, collection_1155_balances.updated_log_index, collection_1155_balances.updated_batch_index)
                   < (EXCLUDED.updated_block, EXCLUDED.updated_log_index, EXCLUDED.updated_batch_index)
                 THEN EXCLUDED.tx_hash ELSE collection_1155_balances.tx_hash END`,
            [transfer.collection, transfer.tokenId, owner, delta,
             transfer.blockNumber, transfer.logIndex, transfer.batchIndex, transfer.txHash],
          );
        };
        // Debit then credit; a self-transfer nets to zero on the same row.
        await applyDelta(transfer.from, `-${transfer.value}`);
        await applyDelta(transfer.to, transfer.value);
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async revertCollection1155Transfer(txHash: string, logIndex: number): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const removed = await client.query<{
        collection: string; token_id: string; from_addr: string; to_addr: string; value: string;
      }>(
        `DELETE FROM collection_1155_transfers WHERE tx_hash = $1 AND log_index = $2
         RETURNING collection, token_id, from_addr, to_addr, value`,
        [txHash, logIndex],
      );
      const zero = "0x0000000000000000000000000000000000000000";
      const affected = new Set<string>();
      for (const row of removed.rows) {
        const reverse = async (owner: string, delta: string) => {
          if (owner.toLowerCase() === zero) return;
          await client.query(
            `UPDATE collection_1155_balances SET balance = balance + $4::numeric
             WHERE collection = $1 AND token_id = $2 AND owner = lower($3)`,
            [row.collection, row.token_id, owner, delta],
          );
          affected.add(`${row.collection}|${row.token_id}|${owner.toLowerCase()}`);
        };
        await reverse(row.from_addr, row.value);
        await reverse(row.to_addr, `-${row.value}`);
      }
      // Rewind each affected balance marker to its latest surviving transfer.
      for (const key of affected) {
        const [collection, tokenId, owner] = key.split("|");
        const latest = await client.query<{ block_number: string; log_index: number; batch_index: number; tx_hash: string }>(
          `SELECT block_number, log_index, batch_index, tx_hash FROM collection_1155_transfers
           WHERE collection = $1 AND token_id = $2 AND (lower(from_addr) = $3 OR lower(to_addr) = $3)
           ORDER BY block_number DESC, log_index DESC, batch_index DESC LIMIT 1`,
          [collection, tokenId, owner],
        );
        if (latest.rows[0]) {
          await client.query(
            `UPDATE collection_1155_balances SET updated_block = $4, updated_log_index = $5,
               updated_batch_index = $6, tx_hash = $7
             WHERE collection = $1 AND token_id = $2 AND owner = $3`,
            [collection, tokenId, owner, latest.rows[0].block_number, latest.rows[0].log_index, latest.rows[0].batch_index, latest.rows[0].tx_hash],
          );
        } else {
          await client.query(
            "DELETE FROM collection_1155_balances WHERE collection = $1 AND token_id = $2 AND owner = $3",
            [collection, tokenId, owner],
          );
        }
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async getCollection1155Balance(collection: string, tokenId: string, owner: string): Promise<Collection1155Balance | null> {
    const result = await this.pool.query(
      `SELECT collection, token_id AS "tokenId", owner, balance, updated_block AS "updatedBlock",
              updated_log_index AS "updatedLogIndex", updated_batch_index AS "updatedBatchIndex", tx_hash AS "txHash"
       FROM collection_1155_balances
       WHERE collection = lower($1) AND token_id = $2 AND owner = lower($3)`,
      [collection, tokenId, owner],
    );
    return (result.rows[0] as Collection1155Balance | undefined) ?? null;
  }

  async getCollection1155Balances(collection: string, tokenId?: string, page?: PageOptions): Promise<Collection1155Balance[]> {
    const result = await this.pool.query(
      `SELECT collection, token_id AS "tokenId", owner, balance, updated_block AS "updatedBlock",
              updated_log_index AS "updatedLogIndex", updated_batch_index AS "updatedBatchIndex", tx_hash AS "txHash"
       FROM collection_1155_balances
       WHERE collection = lower($1) AND balance <> 0 ${tokenId === undefined ? "" : "AND token_id = $2"}
       ORDER BY token_id, owner${pageClause(page)}`,
      tokenId === undefined ? [collection] : [collection, tokenId],
    );
    return result.rows as Collection1155Balance[];
  }

}

export class InMemoryRepository implements Repository {
  ranges = new Map<string, RangeRecord & { invalidated: boolean }>();
  pieces = new Map<string, Piece>();
  transfers: TransferRecord[] = [];
  sales: SaleRecord[] = [];
  marketListings = new Map<string, MarketListingRecord>();
  marketOffers = new Map<string, MarketOfferRecord>();
  marketSales: MarketSaleRecord[] = [];
  contractEvents: ContractEventRecord[] = [];
  collections = new Map<string, CollectionRecord>();
  collectionTransfers: CollectionTransferRecord[] = [];
  collectionTokens = new Map<string, CollectionToken>();
  collection1155Transfers: Collection1155TransferRecord[] = [];
  collection1155Balances = new Map<string, Collection1155Balance>();
  cursor: bigint | null = null;
  invalidatedVouchers = new Set<string>();
  private pieceMarkers = new Map<string, { block: bigint; logIndex: number }>();

  async migrate(): Promise<void> {}

  async getCursor(): Promise<bigint | null> {
    return this.cursor;
  }

  async setCursor(block: bigint): Promise<void> {
    if (this.cursor === null || block > this.cursor) this.cursor = block;
  }

  async upsertRange(range: RangeRecord): Promise<void> {
    const existing = this.ranges.get(range.rangeId);
    if (!existing) {
      this.ranges.set(range.rangeId, { ...range, invalidated: this.invalidatedVouchers.has(range.voucherHash) });
    } else if (existing.buyer === null && range.buyer !== null) {
      existing.buyer = range.buyer; // replay backfills a pre-buyer-field row
    }
  }

  async invalidateVoucher(voucherHash: string): Promise<void> {
    this.invalidatedVouchers.add(voucherHash);
    for (const range of this.ranges.values()) {
      if (range.voucherHash === voucherHash) range.invalidated = true;
    }
  }

  async recordTransfer(transfer: TransferRecord): Promise<void> {
    const exists = this.transfers.some((t) => t.txHash === transfer.txHash && t.logIndex === transfer.logIndex);
    if (!exists) this.transfers.push(transfer);
    const marker = this.pieceMarkers.get(transfer.tokenId);
    const block = BigInt(transfer.blockNumber);
    if (marker && (marker.block > block || (marker.block === block && marker.logIndex >= transfer.logIndex))) return;
    this.pieceMarkers.set(transfer.tokenId, { block, logIndex: transfer.logIndex });
    const piece = this.pieces.get(transfer.tokenId);
    if (piece) piece.owner = transfer.to;
    else this.pieces.set(transfer.tokenId, { tokenId: transfer.tokenId, creator: null, owner: transfer.to, tokenUri: null, rangeId: null, mintedBlock: null, mintTx: null });
  }

  async recordMint(mint: MintRecord): Promise<void> {
    const lowerCreator = mint.creator.toLowerCase();
    const tokenId = BigInt(mint.tokenId);
    let containing: (RangeRecord & { invalidated: boolean }) | undefined;
    for (const range of this.ranges.values()) {
      if (range.creator.toLowerCase() !== lowerCreator) continue;
      if (BigInt(range.rangeStart) > tokenId || tokenId > BigInt(range.rangeEnd)) continue;
      // Highest rangeId wins, matching the Postgres ORDER BY range_id DESC.
      if (!containing || BigInt(range.rangeId) > BigInt(containing.rangeId)) containing = range;
    }
    const piece = this.pieces.get(mint.tokenId) ?? {
      tokenId: mint.tokenId,
      creator: mint.creator,
      owner: mint.buyer,
      tokenUri: null,
      rangeId: null,
      mintedBlock: null,
      mintTx: null,
    };
    piece.creator = mint.creator;
    piece.rangeId = containing?.rangeId ?? piece.rangeId;
    piece.mintedBlock = mint.blockNumber;
    piece.mintTx = mint.txHash;
    const marker = this.pieceMarkers.get(mint.tokenId);
    const block = BigInt(mint.blockNumber);
    if (!marker || marker.block < block || (marker.block === block && marker.logIndex <= mint.logIndex)) {
      piece.owner = mint.buyer;
      this.pieceMarkers.set(mint.tokenId, { block, logIndex: mint.logIndex });
    }
    this.pieces.set(mint.tokenId, piece);
  }

  async recordSale(sale: SaleRecord): Promise<void> {
    const exists = this.sales.some((s) => s.txHash === sale.txHash && s.logIndex === sale.logIndex);
    if (!exists) this.sales.push(sale);
    const piece = this.pieces.get(sale.tokenId);
    if (piece) {
      if (piece.rangeId === null && this.ranges.has(sale.rangeId)) piece.rangeId = sale.rangeId;
      piece.creator = piece.creator ?? sale.creator;
    }
  }

  async getPiece(tokenId: string): Promise<Piece | null> {
    return this.pieces.get(tokenId) ?? null;
  }

  async getSalesByCreator(creator: string, page?: PageOptions): Promise<SaleRecord[]> {
    return slicePage(
      this.sales
        .filter((s) => s.creator.toLowerCase() === creator.toLowerCase())
        .sort((a, b) => Number(BigInt(b.blockNumber) - BigInt(a.blockNumber)) || b.logIndex - a.logIndex),
      page,
    );
  }

  async getListings(page?: PageOptions & { excludeInvalidated?: boolean; excludeExpired?: boolean }): Promise<Listing[]> {
    const now = BigInt(nowSeconds());
    return slicePage([...this.ranges.values()]
      .filter((r) => !page?.excludeInvalidated || !(r.invalidated || this.invalidatedVouchers.has(r.voucherHash)))
      .filter((r) => !page?.excludeExpired || BigInt(r.expiresAt) >= now)
      .sort((a, b) => (BigInt(b.rangeId) > BigInt(a.rangeId) ? 1 : BigInt(b.rangeId) < BigInt(a.rangeId) ? -1 : 0))
      .map((r) => ({
      rangeId: r.rangeId,
      voucherHash: r.voucherHash,
      creator: r.creator,
      buyer: r.buyer,
      rangeStart: r.rangeStart,
      rangeEnd: r.rangeEnd,
      price: r.price,
      expiresAt: r.expiresAt,
      invalidated: r.invalidated || this.invalidatedVouchers.has(r.voucherHash),
    })), page);
  }
  async upsertMarketListing(listing: MarketListingRecord): Promise<void> {
    const existing = this.marketListings.get(listing.listingId);
    if (!existing) {
      this.marketListings.set(listing.listingId, { ...listing, active: true });
    } else {
      existing.collection = existing.collection ?? listing.collection;
      existing.tokenId = existing.tokenId ?? listing.tokenId;
      existing.seller = existing.seller ?? listing.seller;
      if (!isAfter(existing, listing.blockNumber, listing.logIndex)) {
        Object.assign(existing, { price: listing.price, paymentToken: listing.paymentToken, active: true, blockNumber: listing.blockNumber, txHash: listing.txHash, logIndex: listing.logIndex });
      }
    }
    for (const sale of this.marketSales) {
      if (sale.listingId !== listing.listingId) continue;
      sale.collection = sale.collection ?? listing.collection;
      sale.tokenId = sale.tokenId ?? listing.tokenId;
      sale.seller = sale.seller ?? listing.seller;
    }
  }

  async updateMarketListingPrice(listingId: string, price: string, paymentToken: string, blockNumber: string, txHash: string, logIndex?: number): Promise<void> {
    const existing = this.marketListings.get(listingId);
    if (existing && isAfter(existing, blockNumber, logIndex)) return;
    if (existing) Object.assign(existing, { price, paymentToken, blockNumber, txHash, logIndex });
    else this.marketListings.set(listingId, { listingId, collection: null, tokenId: null, seller: null, price, paymentToken, active: true, blockNumber, txHash, logIndex });
  }

  async closeMarketListing(listingId: string, blockNumber: string, txHash: string, logIndex?: number): Promise<void> {
    const existing = this.marketListings.get(listingId);
    if (existing && isAfter(existing, blockNumber, logIndex)) return;
    if (existing) Object.assign(existing, { active: false, blockNumber, txHash, logIndex });
    else this.marketListings.set(listingId, { listingId, collection: null, tokenId: null, seller: null, price: null, paymentToken: null, active: false, blockNumber, txHash, logIndex });
  }

  async upsertMarketOffer(offer: MarketOfferRecord): Promise<void> {
    const existing = this.marketOffers.get(offer.offerId);
    if (!existing) {
      this.marketOffers.set(offer.offerId, { ...offer, status: "active" });
    } else {
      existing.collection = existing.collection ?? offer.collection;
      existing.tokenId = existing.tokenId ?? offer.tokenId;
      existing.bidder = existing.bidder ?? offer.bidder;
      if (!isAfter(existing, offer.blockNumber, offer.logIndex)) {
        Object.assign(existing, { amount: offer.amount, paymentToken: offer.paymentToken, expiresAt: offer.expiresAt, status: "active" as const, blockNumber: offer.blockNumber, txHash: offer.txHash, logIndex: offer.logIndex });
      }
    }
    for (const sale of this.marketSales) {
      if (sale.offerId !== offer.offerId) continue;
      sale.collection = sale.collection ?? offer.collection;
      sale.tokenId = sale.tokenId ?? offer.tokenId;
      sale.buyer = sale.buyer ?? offer.bidder;
    }
  }

  async closeMarketOffer(offerId: string, status: Exclude<MarketOfferStatus, "active">, blockNumber: string, txHash: string, logIndex?: number): Promise<void> {
    const existing = this.marketOffers.get(offerId);
    if (existing && isAfter(existing, blockNumber, logIndex)) return;
    if (existing) Object.assign(existing, { status, blockNumber, txHash, logIndex });
    else this.marketOffers.set(offerId, { offerId, collection: null, tokenId: null, bidder: null, amount: null, paymentToken: null, expiresAt: null, status, blockNumber, txHash, logIndex });
  }

  async recordMarketSale(sale: MarketSaleRecord): Promise<void> {
    if (this.marketSales.some((s) => s.txHash === sale.txHash && s.logIndex === sale.logIndex)) return;
    const enriched = { ...sale };
    if (sale.listingId !== null) {
      const listing = this.marketListings.get(sale.listingId);
      enriched.collection = enriched.collection ?? listing?.collection ?? null;
      enriched.tokenId = enriched.tokenId ?? listing?.tokenId ?? null;
      enriched.seller = enriched.seller ?? listing?.seller ?? null;
    }
    if (sale.offerId !== null) {
      const offer = this.marketOffers.get(sale.offerId);
      enriched.collection = enriched.collection ?? offer?.collection ?? null;
      enriched.tokenId = enriched.tokenId ?? offer?.tokenId ?? null;
      enriched.buyer = enriched.buyer ?? offer?.bidder ?? null;
    }
    this.marketSales.push(enriched);
  }

  async recordContractEvent(event: ContractEventRecord): Promise<void> {
    if (this.contractEvents.some((e) => e.txHash === event.txHash && e.logIndex === event.logIndex)) return;
    this.contractEvents.push(event);
  }

  async getMarketListings(page?: PageOptions): Promise<MarketListingRecord[]> {
    // collection IS NOT NULL hides PriceUpdated placeholders (partial
    // start) until their Listed event fills the row; a real listing
    // always carries its collection.
    return slicePage([...this.marketListings.values()]
      .filter((l) => l.active && l.collection !== null)
      .sort((a, b) => (BigInt(b.listingId) > BigInt(a.listingId) ? 1 : BigInt(b.listingId) < BigInt(a.listingId) ? -1 : 0)), page);
  }

  async getMarketOffers(page?: PageOptions): Promise<MarketOfferRecord[]> {
    const now = BigInt(nowSeconds());
    return slicePage([...this.marketOffers.values()]
      .filter((o) => o.status === "active" && (o.expiresAt === null || BigInt(o.expiresAt) >= now))
      .sort((a, b) => (BigInt(b.offerId) > BigInt(a.offerId) ? 1 : BigInt(b.offerId) < BigInt(a.offerId) ? -1 : 0)), page);
  }

  async getMarketSales(page?: PageOptions): Promise<MarketSaleRecord[]> {
    return slicePage(
      [...this.marketSales].sort((a, b) => Number(BigInt(b.blockNumber) - BigInt(a.blockNumber)) || b.logIndex - a.logIndex),
      page,
      100,
    );
  }


  async ensureCollection(collection: EnsureCollectionRecord): Promise<void> {
    const address = collection.address.toLowerCase();
    const existing = this.collections.get(address);
    if (existing) {
      existing.creator = collection.updateCreator && collection.creator ? collection.creator : existing.creator ?? collection.creator;
      existing.name = collection.updateMetadata && collection.name !== null ? collection.name : existing.name ?? collection.name;
      existing.category =
        collection.updateMetadata && collection.category !== null ? collection.category : existing.category ?? collection.category;
      existing.metadataUri =
        collection.updateMetadata && collection.metadataUri != null
          ? collection.metadataUri
          : existing.metadataUri ?? collection.metadataUri ?? null;
      if (existing.source === "config" && collection.source !== "config") existing.source = collection.source;
      return;
    }
    this.collections.set(address, {
      address,
      creator: collection.creator,
      name: collection.name,
      category: collection.category,
      metadataUri: collection.metadataUri ?? null,
      source: collection.source,
      standard: null,
      active: true,
      discoveredBlock: collection.discoveredBlock,
      lastIndexedBlock: (BigInt(collection.startBlock) - 1n).toString(),
    });
  }

  async setCollectionActive(address: string, active: boolean): Promise<void> {
    const existing = this.collections.get(address.toLowerCase());
    if (existing) existing.active = active;
  }

  async getCollections(page?: PageOptions): Promise<CollectionRecord[]> {
    return slicePage([...this.collections.values()].sort(
      (a, b) => Number(BigInt(a.discoveredBlock) - BigInt(b.discoveredBlock)) || a.address.localeCompare(b.address),
    ), page);
  }

  async setCollectionCursor(address: string, block: bigint): Promise<void> {
    const existing = this.collections.get(address.toLowerCase());
    if (!existing) return;
    if (existing.lastIndexedBlock === null || BigInt(existing.lastIndexedBlock) < block) {
      existing.lastIndexedBlock = block.toString();
    }
  }

  async recordCollectionTransfer(transfer: CollectionTransferRecord): Promise<void> {
    const collection = transfer.collection.toLowerCase();
    await this.ensureCollection({
      address: collection, creator: null, name: null, category: null,
      source: "config", discoveredBlock: transfer.blockNumber, startBlock: transfer.blockNumber,
    });
    const known = this.collections.get(collection);
    if (known && known.standard === null) known.standard = "erc721";
    if (!this.collectionTransfers.some((t) => t.txHash === transfer.txHash && t.logIndex === transfer.logIndex)) {
      this.collectionTransfers.push({ ...transfer, collection });
    }
    const key = `${collection}:${transfer.tokenId}`;
    const existing = this.collectionTokens.get(key);
    const newer =
      !existing ||
      BigInt(transfer.blockNumber) > BigInt(existing.updatedBlock) ||
      (BigInt(transfer.blockNumber) === BigInt(existing.updatedBlock) && transfer.logIndex > existing.updatedLogIndex);
    if (newer) {
      this.collectionTokens.set(key, {
        collection,
        tokenId: transfer.tokenId,
        owner: transfer.to,
        updatedBlock: transfer.blockNumber,
        updatedLogIndex: transfer.logIndex,
        txHash: transfer.txHash,
      });
    }
  }

  async revertCollectionTransfer(txHash: string, logIndex: number): Promise<void> {
    const index = this.collectionTransfers.findIndex((t) => t.txHash === txHash && t.logIndex === logIndex);
    if (index === -1) return;
    const [removed] = this.collectionTransfers.splice(index, 1);
    const key = `${removed.collection}:${removed.tokenId}`;
    const remaining = this.collectionTransfers
      .filter((t) => t.collection === removed.collection && t.tokenId === removed.tokenId)
      .sort((a, b) => Number(BigInt(b.blockNumber) - BigInt(a.blockNumber)) || b.logIndex - a.logIndex);
    if (remaining[0]) {
      this.collectionTokens.set(key, {
        collection: removed.collection,
        tokenId: removed.tokenId,
        owner: remaining[0].to,
        updatedBlock: remaining[0].blockNumber,
        updatedLogIndex: remaining[0].logIndex,
        txHash: remaining[0].txHash,
      });
    } else {
      this.collectionTokens.delete(key);
    }
  }

  async getCollectionToken(collection: string, tokenId: string): Promise<CollectionToken | null> {
    return this.collectionTokens.get(`${collection.toLowerCase()}:${tokenId}`) ?? null;
  }

  async getCollectionTokens(collection: string, page?: PageOptions): Promise<CollectionToken[]> {
    const lower = collection.toLowerCase();
    return slicePage(
      [...this.collectionTokens.values()]
        .filter((t) => t.collection === lower)
        .sort((a, b) => (BigInt(a.tokenId) > BigInt(b.tokenId) ? 1 : -1)),
      page,
    );
  }

  async recordCollection1155Transfer(transfer: Collection1155TransferRecord): Promise<void> {
    const collection = transfer.collection.toLowerCase();
    await this.ensureCollection({
      address: collection, creator: null, name: null, category: null,
      source: "config", discoveredBlock: transfer.blockNumber, startBlock: transfer.blockNumber,
    });
    const known = this.collections.get(collection);
    if (known && known.standard === null) known.standard = "erc1155";
    const duplicate = this.collection1155Transfers.some(
      (t) => t.txHash === transfer.txHash && t.logIndex === transfer.logIndex && t.batchIndex === transfer.batchIndex,
    );
    if (duplicate) return; // balances move only for new transfer rows
    this.collection1155Transfers.push({ ...transfer, collection });
    const zero = "0x0000000000000000000000000000000000000000";
    const applyDelta = (ownerRaw: string, delta: bigint) => {
      const owner = ownerRaw.toLowerCase();
      if (owner === zero) return;
      const key = `${collection}:${transfer.tokenId}:${owner}`;
      const existing = this.collection1155Balances.get(key);
      const newer =
        !existing ||
        BigInt(transfer.blockNumber) > BigInt(existing.updatedBlock) ||
        (BigInt(transfer.blockNumber) === BigInt(existing.updatedBlock) &&
          (transfer.logIndex > existing.updatedLogIndex ||
            (transfer.logIndex === existing.updatedLogIndex && transfer.batchIndex > existing.updatedBatchIndex)));
      this.collection1155Balances.set(key, {
        collection,
        tokenId: transfer.tokenId,
        owner,
        balance: ((existing ? BigInt(existing.balance) : 0n) + delta).toString(),
        updatedBlock: newer ? transfer.blockNumber : existing.updatedBlock,
        updatedLogIndex: newer ? transfer.logIndex : existing.updatedLogIndex,
        updatedBatchIndex: newer ? transfer.batchIndex : existing.updatedBatchIndex,
        txHash: newer ? transfer.txHash : existing.txHash,
      });
    };
    applyDelta(transfer.from, -BigInt(transfer.value));
    applyDelta(transfer.to, BigInt(transfer.value));
  }

  async revertCollection1155Transfer(txHash: string, logIndex: number): Promise<void> {
    const removed = this.collection1155Transfers.filter((t) => t.txHash === txHash && t.logIndex === logIndex);
    if (removed.length === 0) return;
    this.collection1155Transfers = this.collection1155Transfers.filter(
      (t) => !(t.txHash === txHash && t.logIndex === logIndex),
    );
    const zero = "0x0000000000000000000000000000000000000000";
    const affected = new Set<string>();
    for (const row of removed) {
      const reverse = (ownerRaw: string, delta: bigint) => {
        const owner = ownerRaw.toLowerCase();
        if (owner === zero) return;
        const key = `${row.collection}:${row.tokenId}:${owner}`;
        const existing = this.collection1155Balances.get(key);
        if (existing) existing.balance = (BigInt(existing.balance) + delta).toString();
        affected.add(key);
      };
      reverse(row.from, BigInt(row.value));
      reverse(row.to, -BigInt(row.value));
    }
    for (const key of affected) {
      const [collection, tokenId, owner] = key.split(":");
      const remaining = this.collection1155Transfers
        .filter(
          (t) => t.collection === collection && t.tokenId === tokenId &&
            (t.from.toLowerCase() === owner || t.to.toLowerCase() === owner),
        )
        .sort(
          (a, b) =>
            Number(BigInt(b.blockNumber) - BigInt(a.blockNumber)) ||
            b.logIndex - a.logIndex ||
            b.batchIndex - a.batchIndex,
        );
      const existing = this.collection1155Balances.get(key);
      if (!existing) continue;
      if (remaining[0]) {
        existing.updatedBlock = remaining[0].blockNumber;
        existing.updatedLogIndex = remaining[0].logIndex;
        existing.updatedBatchIndex = remaining[0].batchIndex;
        existing.txHash = remaining[0].txHash;
      } else {
        this.collection1155Balances.delete(key);
      }
    }
  }

  async getCollection1155Balance(collection: string, tokenId: string, owner: string): Promise<Collection1155Balance | null> {
    return this.collection1155Balances.get(`${collection.toLowerCase()}:${tokenId}:${owner.toLowerCase()}`) ?? null;
  }

  async getCollection1155Balances(collection: string, tokenId?: string, page?: PageOptions): Promise<Collection1155Balance[]> {
    const lower = collection.toLowerCase();
    return slicePage(
      [...this.collection1155Balances.values()]
        .filter((b) => b.collection === lower && b.balance !== "0" && (tokenId === undefined || b.tokenId === tokenId))
        .sort((a, b) => (BigInt(a.tokenId) > BigInt(b.tokenId) ? 1 : BigInt(a.tokenId) < BigInt(b.tokenId) ? -1 : a.owner.localeCompare(b.owner))),
      page,
    );
  }
}
