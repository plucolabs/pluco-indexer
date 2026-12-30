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
  Piece,
  RangeRecord,
  Repository,
  SaleRecord,
  TransferRecord,
} from "./types.js";

export class PgRepository implements Repository {
  constructor(private readonly pool: Pool) {}

  async migrate(): Promise<void> {
    await this.pool.query(INIT_SQL);
  }

  async getCursor(): Promise<bigint | null> {
    const result = await this.pool.query<{ value: string }>(
      "SELECT value FROM sync_state WHERE key = 'last_indexed_block'",
    );
    return result.rows[0] ? BigInt(result.rows[0].value) : null;
  }

  async setCursor(block: bigint): Promise<void> {
    await this.pool.query(
      "INSERT INTO sync_state (key, value) VALUES ('last_indexed_block', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
      [block.toString()],
    );
  }

  async upsertRange(range: RangeRecord): Promise<void> {
    await this.pool.query(
      `INSERT INTO ranges (range_id, voucher_hash, creator, buyer, range_start, range_end, price, expires_at, block_number, tx_hash)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       ON CONFLICT (range_id) DO NOTHING`,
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
    await this.pool.query("UPDATE ranges SET invalidated = TRUE WHERE voucher_hash = $1", [voucherHash]);
  }

  async recordTransfer(transfer: TransferRecord): Promise<void> {
    await this.pool.query(
      `INSERT INTO transfers (token_id, from_addr, to_addr, block_number, tx_hash, log_index)
       VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (tx_hash, log_index) DO NOTHING`,
      [transfer.tokenId, transfer.from, transfer.to, transfer.blockNumber, transfer.txHash, transfer.logIndex],
    );
    await this.pool.query(
      `INSERT INTO pieces (token_id, owner)
       VALUES ($1,$2)
       ON CONFLICT (token_id) DO UPDATE SET owner = EXCLUDED.owner`,
      [transfer.tokenId, transfer.to],
    );
  }

  async recordMint(mint: MintRecord): Promise<void> {
    const range = await this.pool.query<{ range_id: string }>(
      "SELECT range_id FROM ranges WHERE lower(creator) = lower($1) ORDER BY range_id DESC LIMIT 1",
      [mint.creator],
    );
    await this.pool.query(
      `INSERT INTO pieces (token_id, creator, owner, range_id, minted_block, mint_tx)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (token_id) DO UPDATE SET creator = EXCLUDED.creator, owner = EXCLUDED.owner,
         minted_block = EXCLUDED.minted_block, mint_tx = EXCLUDED.mint_tx`,
      [
        mint.tokenId,
        mint.creator,
        mint.buyer,
        range.rows[0]?.range_id ?? null,
        mint.blockNumber,
        mint.txHash,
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
  }

  async getPiece(tokenId: string): Promise<Piece | null> {
    const result = await this.pool.query(
      "SELECT token_id AS \"tokenId\", creator, owner, token_uri AS \"tokenUri\", range_id AS \"rangeId\", minted_block AS \"mintedBlock\", mint_tx AS \"mintTx\" FROM pieces WHERE token_id = $1",
      [tokenId],
    );
    return (result.rows[0] as Piece | undefined) ?? null;
  }

  async getSalesByCreator(creator: string): Promise<SaleRecord[]> {
    const result = await this.pool.query(
      "SELECT voucher_hash AS \"voucherHash\", range_id AS \"rangeId\", token_id AS \"tokenId\", buyer, creator, price, fee, block_number AS \"blockNumber\", tx_hash AS \"txHash\", log_index AS \"logIndex\" FROM sales WHERE lower(creator) = lower($1) ORDER BY block_number DESC",
      [creator],
    );
    return result.rows as SaleRecord[];
  }

  async getListings(): Promise<Listing[]> {
    const result = await this.pool.query(
      "SELECT range_id AS \"rangeId\", voucher_hash AS \"voucherHash\", creator, buyer, range_start AS \"rangeStart\", range_end AS \"rangeEnd\", price, expires_at AS \"expiresAt\", invalidated FROM ranges ORDER BY range_id DESC",
    );
    return result.rows as Listing[];
  }
  async upsertMarketListing(listing: MarketListingRecord): Promise<void> {
    await this.pool.query(
      `INSERT INTO market_listings (listing_id, collection, token_id, seller, price, payment_token, active, block_number, tx_hash)
       VALUES ($1,$2,$3,$4,$5,$6,TRUE,$7,$8)
       ON CONFLICT (listing_id) DO UPDATE SET collection = EXCLUDED.collection, token_id = EXCLUDED.token_id,
         seller = EXCLUDED.seller, price = EXCLUDED.price, payment_token = EXCLUDED.payment_token,
         active = TRUE, block_number = EXCLUDED.block_number, tx_hash = EXCLUDED.tx_hash
       WHERE market_listings.block_number <= EXCLUDED.block_number`,
      [listing.listingId, listing.collection, listing.tokenId, listing.seller, listing.price, listing.paymentToken, listing.blockNumber, listing.txHash],
    );
  }

  async updateMarketListingPrice(listingId: string, price: string, paymentToken: string, blockNumber: string, txHash: string): Promise<void> {
    await this.pool.query(
      `INSERT INTO market_listings (listing_id, price, payment_token, active, block_number, tx_hash)
       VALUES ($1,$2,$3,TRUE,$4,$5)
       ON CONFLICT (listing_id) DO UPDATE SET price = EXCLUDED.price, payment_token = EXCLUDED.payment_token,
         block_number = EXCLUDED.block_number, tx_hash = EXCLUDED.tx_hash
       WHERE market_listings.block_number <= EXCLUDED.block_number`,
      [listingId, price, paymentToken, blockNumber, txHash],
    );
  }

  async closeMarketListing(listingId: string, blockNumber: string, txHash: string): Promise<void> {
    await this.pool.query(
      `INSERT INTO market_listings (listing_id, active, block_number, tx_hash)
       VALUES ($1,FALSE,$2,$3)
       ON CONFLICT (listing_id) DO UPDATE SET active = FALSE,
         block_number = EXCLUDED.block_number, tx_hash = EXCLUDED.tx_hash
       WHERE market_listings.block_number <= EXCLUDED.block_number`,
      [listingId, blockNumber, txHash],
    );
  }

  async upsertMarketOffer(offer: MarketOfferRecord): Promise<void> {
    await this.pool.query(
      `INSERT INTO market_offers (offer_id, collection, token_id, bidder, amount, payment_token, expires_at, status, block_number, tx_hash)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'active',$8,$9)
       ON CONFLICT (offer_id) DO UPDATE SET collection = EXCLUDED.collection, token_id = EXCLUDED.token_id,
         bidder = EXCLUDED.bidder, amount = EXCLUDED.amount, payment_token = EXCLUDED.payment_token,
         expires_at = EXCLUDED.expires_at, status = 'active',
         block_number = EXCLUDED.block_number, tx_hash = EXCLUDED.tx_hash
       WHERE market_offers.block_number <= EXCLUDED.block_number`,
      [offer.offerId, offer.collection, offer.tokenId, offer.bidder, offer.amount, offer.paymentToken, offer.expiresAt, offer.blockNumber, offer.txHash],
    );
  }

  async closeMarketOffer(offerId: string, status: Exclude<MarketOfferStatus, "active">, blockNumber: string, txHash: string): Promise<void> {
    await this.pool.query(
      `INSERT INTO market_offers (offer_id, status, block_number, tx_hash)
       VALUES ($1,$2,$3,$4)
       ON CONFLICT (offer_id) DO UPDATE SET status = EXCLUDED.status,
         block_number = EXCLUDED.block_number, tx_hash = EXCLUDED.tx_hash
       WHERE market_offers.block_number <= EXCLUDED.block_number`,
      [offerId, status, blockNumber, txHash],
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

  async getMarketListings(): Promise<MarketListingRecord[]> {
    const result = await this.pool.query(
      `SELECT listing_id AS "listingId", collection, token_id AS "tokenId", seller, price,
              payment_token AS "paymentToken", active, block_number AS "blockNumber", tx_hash AS "txHash"
       FROM market_listings WHERE active ORDER BY listing_id DESC`,
    );
    return result.rows as MarketListingRecord[];
  }

  async getMarketOffers(): Promise<MarketOfferRecord[]> {
    const result = await this.pool.query(
      `SELECT offer_id AS "offerId", collection, token_id AS "tokenId", bidder, amount,
              payment_token AS "paymentToken", expires_at AS "expiresAt", status,
              block_number AS "blockNumber", tx_hash AS "txHash"
       FROM market_offers WHERE status = 'active' ORDER BY offer_id DESC`,
    );
    return result.rows as MarketOfferRecord[];
  }

  async getMarketSales(): Promise<MarketSaleRecord[]> {
    const result = await this.pool.query(
      `SELECT kind, listing_id AS "listingId", offer_id AS "offerId", collection, token_id AS "tokenId",
              seller, buyer, price, royalty, fee, payment_token AS "paymentToken",
              block_number AS "blockNumber", tx_hash AS "txHash", log_index AS "logIndex"
       FROM market_sales ORDER BY block_number DESC, log_index DESC LIMIT 100`,
    );
    return result.rows as MarketSaleRecord[];
  }

  async ensureCollection(collection: EnsureCollectionRecord): Promise<void> {
    await this.pool.query(
      `INSERT INTO collections (address, creator, name, category, source, active, discovered_block, last_indexed_block)
       VALUES (lower($1),$2,$3,$4,$5,TRUE,$6,$7::numeric - 1)
       ON CONFLICT (address) DO UPDATE SET
         creator = COALESCE(collections.creator, EXCLUDED.creator),
         name = COALESCE(collections.name, EXCLUDED.name),
         category = COALESCE(collections.category, EXCLUDED.category)`,
      [collection.address, collection.creator, collection.name, collection.category, collection.source, collection.discoveredBlock, collection.startBlock],
    );
  }

  async setCollectionActive(address: string, active: boolean): Promise<void> {
    await this.pool.query("UPDATE collections SET active = $2 WHERE address = lower($1)", [address, active]);
  }

  async getCollections(): Promise<CollectionRecord[]> {
    const result = await this.pool.query(
      `SELECT address, creator, name, category, source, standard, active,
              discovered_block AS "discoveredBlock", last_indexed_block AS "lastIndexedBlock"
       FROM collections ORDER BY discovered_block, address`,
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

  async getCollectionTokens(collection: string): Promise<CollectionToken[]> {
    const result = await this.pool.query(
      `SELECT collection, token_id AS "tokenId", owner, updated_block AS "updatedBlock",
              updated_log_index AS "updatedLogIndex", tx_hash AS "txHash"
       FROM collection_tokens WHERE collection = lower($1) ORDER BY token_id`,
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

  async getCollection1155Balances(collection: string, tokenId?: string): Promise<Collection1155Balance[]> {
    const result = await this.pool.query(
      `SELECT collection, token_id AS "tokenId", owner, balance, updated_block AS "updatedBlock",
              updated_log_index AS "updatedLogIndex", updated_batch_index AS "updatedBatchIndex", tx_hash AS "txHash"
       FROM collection_1155_balances
       WHERE collection = lower($1) AND balance <> 0 ${tokenId === undefined ? "" : "AND token_id = $2"}
       ORDER BY token_id, owner`,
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

  async migrate(): Promise<void> {}

  async getCursor(): Promise<bigint | null> {
    return this.cursor;
  }

  async setCursor(block: bigint): Promise<void> {
    this.cursor = block;
  }

  async upsertRange(range: RangeRecord): Promise<void> {
    if (!this.ranges.has(range.rangeId)) this.ranges.set(range.rangeId, { ...range, invalidated: false });
  }

  async invalidateVoucher(voucherHash: string): Promise<void> {
    for (const range of this.ranges.values()) {
      if (range.voucherHash === voucherHash) range.invalidated = true;
    }
  }

  async recordTransfer(transfer: TransferRecord): Promise<void> {
    const exists = this.transfers.some((t) => t.txHash === transfer.txHash && t.logIndex === transfer.logIndex);
    if (exists) return;
    this.transfers.push(transfer);
    const piece = this.pieces.get(transfer.tokenId);
    if (piece) piece.owner = transfer.to;
    else this.pieces.set(transfer.tokenId, { tokenId: transfer.tokenId, creator: null, owner: transfer.to, tokenUri: null, rangeId: null, mintedBlock: null, mintTx: null });
  }

  async recordMint(mint: MintRecord): Promise<void> {
    const lowerCreator = mint.creator.toLowerCase();
    let latest: (RangeRecord & { invalidated: boolean }) | undefined;
    for (const range of this.ranges.values()) {
      if (range.creator.toLowerCase() !== lowerCreator) continue;
      if (!latest || BigInt(range.rangeId) > BigInt(latest.rangeId)) latest = range;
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
    piece.owner = mint.buyer;
    piece.rangeId = latest?.rangeId ?? null;
    piece.mintedBlock = mint.blockNumber;
    piece.mintTx = mint.txHash;
    this.pieces.set(mint.tokenId, piece);
  }

  async recordSale(sale: SaleRecord): Promise<void> {
    const exists = this.sales.some((s) => s.txHash === sale.txHash && s.logIndex === sale.logIndex);
    if (!exists) this.sales.push(sale);
  }

  async getPiece(tokenId: string): Promise<Piece | null> {
    return this.pieces.get(tokenId) ?? null;
  }

  async getSalesByCreator(creator: string): Promise<SaleRecord[]> {
    return this.sales.filter((s) => s.creator.toLowerCase() === creator.toLowerCase());
  }

  async getListings(): Promise<Listing[]> {
    return [...this.ranges.values()].map((r) => ({
      rangeId: r.rangeId,
      voucherHash: r.voucherHash,
      creator: r.creator,
      buyer: r.buyer,
      rangeStart: r.rangeStart,
      rangeEnd: r.rangeEnd,
      price: r.price,
      expiresAt: r.expiresAt,
      invalidated: r.invalidated,
    }));
  }
  async upsertMarketListing(listing: MarketListingRecord): Promise<void> {
    const existing = this.marketListings.get(listing.listingId);
    if (existing && BigInt(existing.blockNumber) > BigInt(listing.blockNumber)) return;
    this.marketListings.set(listing.listingId, { ...listing, active: true });
  }

  async updateMarketListingPrice(listingId: string, price: string, paymentToken: string, blockNumber: string, txHash: string): Promise<void> {
    const existing = this.marketListings.get(listingId);
    if (existing && BigInt(existing.blockNumber) > BigInt(blockNumber)) return;
    if (existing) Object.assign(existing, { price, paymentToken, blockNumber, txHash });
    else this.marketListings.set(listingId, { listingId, collection: null, tokenId: null, seller: null, price, paymentToken, active: true, blockNumber, txHash });
  }

  async closeMarketListing(listingId: string, blockNumber: string, txHash: string): Promise<void> {
    const existing = this.marketListings.get(listingId);
    if (existing && BigInt(existing.blockNumber) > BigInt(blockNumber)) return;
    if (existing) Object.assign(existing, { active: false, blockNumber, txHash });
    else this.marketListings.set(listingId, { listingId, collection: null, tokenId: null, seller: null, price: null, paymentToken: null, active: false, blockNumber, txHash });
  }

  async upsertMarketOffer(offer: MarketOfferRecord): Promise<void> {
    const existing = this.marketOffers.get(offer.offerId);
    if (existing && BigInt(existing.blockNumber) > BigInt(offer.blockNumber)) return;
    this.marketOffers.set(offer.offerId, { ...offer, status: "active" });
  }

  async closeMarketOffer(offerId: string, status: Exclude<MarketOfferStatus, "active">, blockNumber: string, txHash: string): Promise<void> {
    const existing = this.marketOffers.get(offerId);
    if (existing && BigInt(existing.blockNumber) > BigInt(blockNumber)) return;
    if (existing) Object.assign(existing, { status, blockNumber, txHash });
    else this.marketOffers.set(offerId, { offerId, collection: null, tokenId: null, bidder: null, amount: null, paymentToken: null, expiresAt: null, status, blockNumber, txHash });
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

  async getMarketListings(): Promise<MarketListingRecord[]> {
    return [...this.marketListings.values()]
      .filter((l) => l.active)
      .sort((a, b) => (BigInt(b.listingId) > BigInt(a.listingId) ? 1 : -1));
  }

  async getMarketOffers(): Promise<MarketOfferRecord[]> {
    return [...this.marketOffers.values()]
      .filter((o) => o.status === "active")
      .sort((a, b) => (BigInt(b.offerId) > BigInt(a.offerId) ? 1 : -1));
  }

  async getMarketSales(): Promise<MarketSaleRecord[]> {
    return [...this.marketSales]
      .sort((a, b) => Number(BigInt(b.blockNumber) - BigInt(a.blockNumber)) || b.logIndex - a.logIndex)
      .slice(0, 100);
  }


  async ensureCollection(collection: EnsureCollectionRecord): Promise<void> {
    const address = collection.address.toLowerCase();
    const existing = this.collections.get(address);
    if (existing) {
      existing.creator = existing.creator ?? collection.creator;
      existing.name = existing.name ?? collection.name;
      existing.category = existing.category ?? collection.category;
      return;
    }
    this.collections.set(address, {
      address,
      creator: collection.creator,
      name: collection.name,
      category: collection.category,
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

  async getCollections(): Promise<CollectionRecord[]> {
    return [...this.collections.values()].sort(
      (a, b) => Number(BigInt(a.discoveredBlock) - BigInt(b.discoveredBlock)) || a.address.localeCompare(b.address),
    );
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

  async getCollectionTokens(collection: string): Promise<CollectionToken[]> {
    const lower = collection.toLowerCase();
    return [...this.collectionTokens.values()]
      .filter((t) => t.collection === lower)
      .sort((a, b) => (BigInt(a.tokenId) > BigInt(b.tokenId) ? 1 : -1));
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

  async getCollection1155Balances(collection: string, tokenId?: string): Promise<Collection1155Balance[]> {
    const lower = collection.toLowerCase();
    return [...this.collection1155Balances.values()]
      .filter((b) => b.collection === lower && b.balance !== "0" && (tokenId === undefined || b.tokenId === tokenId))
      .sort((a, b) => (BigInt(a.tokenId) > BigInt(b.tokenId) ? 1 : BigInt(a.tokenId) < BigInt(b.tokenId) ? -1 : a.owner.localeCompare(b.owner)));
  }
}
