import type { Pool } from "pg";
import { INIT_SQL } from "./schema.js";
import type { Listing, MintRecord, Piece, RangeRecord, Repository, SaleRecord, TransferRecord } from "./types.js";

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
}

export class InMemoryRepository implements Repository {
  ranges = new Map<string, RangeRecord & { invalidated: boolean }>();
  pieces = new Map<string, Piece>();
  transfers: TransferRecord[] = [];
  sales: SaleRecord[] = [];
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
}
