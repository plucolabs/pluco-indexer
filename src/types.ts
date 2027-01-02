export interface RangeRecord {
  rangeId: string;
  voucherHash: string;
  creator: string;
  buyer: string | null;
  rangeStart: string;
  rangeEnd: string;
  price: string;
  expiresAt: string;
  blockNumber: string;
  txHash: string;
}

export interface TransferRecord {
  tokenId: string;
  from: string;
  to: string;
  blockNumber: string;
  txHash: string;
  logIndex: number;
}

export interface MintRecord {
  tokenId: string;
  buyer: string;
  creator: string;
  price: string;
  fee: string;
  blockNumber: string;
  txHash: string;
  logIndex: number;
}

export interface SaleRecord {
  voucherHash: string;
  rangeId: string;
  tokenId: string;
  buyer: string;
  creator: string;
  price: string;
  fee: string;
  blockNumber: string;
  txHash: string;
  logIndex: number;
}

export interface Piece {
  tokenId: string;
  creator: string | null;
  owner: string;
  tokenUri: string | null;
  rangeId: string | null;
  mintedBlock: string | null;
  mintTx: string | null;
}

export interface Listing {
  rangeId: string;
  voucherHash: string;
  creator: string;
  buyer: string | null;
  rangeStart: string;
  rangeEnd: string;
  price: string;
  expiresAt: string;
  invalidated: boolean;
}

/** Optional pagination for list reads; omitted limit means every row (market sales default to 100). */
export interface PageOptions {
  limit?: number;
  offset?: number;
}

export interface Repository {
  migrate(): Promise<void>;
  getCursor(): Promise<bigint | null>;
  setCursor(block: bigint): Promise<void>;
  upsertRange(range: RangeRecord): Promise<void>;
  invalidateVoucher(voucherHash: string): Promise<void>;
  recordTransfer(transfer: TransferRecord): Promise<void>;
  recordMint(mint: MintRecord): Promise<void>;
  recordSale(sale: SaleRecord): Promise<void>;
  getPiece(tokenId: string): Promise<Piece | null>;
  getSalesByCreator(creator: string, page?: PageOptions): Promise<SaleRecord[]>;
  getListings(page?: PageOptions & { excludeInvalidated?: boolean; excludeExpired?: boolean }): Promise<Listing[]>;
  upsertMarketListing(listing: MarketListingRecord): Promise<void>;
  updateMarketListingPrice(listingId: string, price: string, paymentToken: string, blockNumber: string, txHash: string, logIndex?: number): Promise<void>;
  closeMarketListing(listingId: string, blockNumber: string, txHash: string, logIndex?: number): Promise<void>;
  upsertMarketOffer(offer: MarketOfferRecord): Promise<void>;
  closeMarketOffer(offerId: string, status: Exclude<MarketOfferStatus, "active">, blockNumber: string, txHash: string, logIndex?: number): Promise<void>;
  recordMarketSale(sale: MarketSaleRecord): Promise<void>;
  recordContractEvent(event: ContractEventRecord): Promise<void>;
  ensureCollection(collection: EnsureCollectionRecord): Promise<void>;
  setCollectionActive(address: string, active: boolean): Promise<void>;
  getCollections(page?: PageOptions): Promise<CollectionRecord[]>;
  setCollectionCursor(address: string, block: bigint): Promise<void>;
  recordCollectionTransfer(transfer: CollectionTransferRecord): Promise<void>;
  revertCollectionTransfer(txHash: string, logIndex: number): Promise<void>;
  getCollectionToken(collection: string, tokenId: string): Promise<CollectionToken | null>;
  getCollectionTokens(collection: string, page?: PageOptions): Promise<CollectionToken[]>;
  recordCollection1155Transfer(transfer: Collection1155TransferRecord): Promise<void>;
  revertCollection1155Transfer(txHash: string, logIndex: number): Promise<void>;
  getCollection1155Balance(collection: string, tokenId: string, owner: string): Promise<Collection1155Balance | null>;
  getCollection1155Balances(collection: string, tokenId?: string, page?: PageOptions): Promise<Collection1155Balance[]>;
  /** Active listings with a known collection (PriceUpdated placeholders stay hidden until Listed fills them). */
  getMarketListings(page?: PageOptions): Promise<MarketListingRecord[]>;
  /** Active offers that have not passed expiresAt (acceptOffer reverts after expiry, event or not). */
  getMarketOffers(page?: PageOptions): Promise<MarketOfferRecord[]>;
  getMarketSales(page?: PageOptions): Promise<MarketSaleRecord[]>;
}

/** One row of `market_listings`: a PlucoMarketplace Listed event, kept current by PriceUpdated/Delisted/Sold. */
export interface MarketListingRecord {
  listingId: string;
  collection: string | null;
  tokenId: string | null;
  seller: string | null;
  price: string | null;
  paymentToken: string | null;
  active: boolean;
  blockNumber: string;
  txHash: string;
  /** Log index of the last applied listing event; with blockNumber it orders same-block updates. */
  logIndex?: number;
}

export type MarketOfferStatus = "active" | "cancelled" | "expired" | "accepted";

/** One row of `market_offers`: a PlucoMarketplace OfferMade event and its terminal state. */
export interface MarketOfferRecord {
  offerId: string;
  collection: string | null;
  tokenId: string | null;
  bidder: string | null;
  amount: string | null;
  paymentToken: string | null;
  expiresAt: string | null;
  status: MarketOfferStatus;
  blockNumber: string;
  txHash: string;
  /** Log index of the last applied offer event; with blockNumber it orders same-block updates. */
  logIndex?: number;
}

/**
 * One row of `market_sales`: a PlucoMarketplace Sold or OfferAccepted event.
 * Sold carries no collection/tokenId/seller and OfferAccepted carries no
 * collection/tokenId/bidder; those fields are enriched from the indexed
 * listing/offer row when present, otherwise null.
 */
export interface MarketSaleRecord {
  kind: "sold" | "offerAccepted";
  listingId: string | null;
  offerId: string | null;
  collection: string | null;
  tokenId: string | null;
  seller: string | null;
  buyer: string | null;
  price: string;
  royalty: string;
  fee: string;
  paymentToken: string;
  blockNumber: string;
  txHash: string;
  logIndex: number;
}

/**
 * One row of `contract_events`: admin/auxiliary events from either contract
 * (Withdrawn, WithdrawnTo, FeeSet, TreasurySet, RoyaltySet, VoucherSignerSet,
 * RegistrySet, PaymentTokenSet, OwnershipTransferred, Paused, Unpaused,
 * approvals, metadata updates) recorded verbatim with their source.
 */
export interface ContractEventRecord {
  source: "storefront" | "marketplace" | "registry" | "factory" | "collection" | "attestation";
  eventName: string;
  address: string | null;
  args: Record<string, string>;
  blockNumber: string;
  txHash: string;
  logIndex: number;
}

export type CollectionSource = "registry" | "factory" | "marketplace" | "config";

/** Input for discovering a collection contract whose Transfer logs are watched. */
export interface EnsureCollectionRecord {
  address: string;
  creator: string | null;
  name: string | null;
  category: string | null;
  source: CollectionSource;
  discoveredBlock: string;
  /** First block to scan for this collection's transfers (its cursor starts one below). */
  startBlock: string;
  /** CollectionArtistChanged: overwrite the stored creator instead of first-writer-wins. */
  updateCreator?: boolean;
  /** Registry metadata URI, when the discovering event/re-read carries it. */
  metadataUri?: string | null;
  /**
   * CollectionMetadataUpdated (setMetadataURI / setNameCategory): overwrite
   * stored name/category/metadataUri with the values supplied (a null field
   * still preserves the stored one; an empty category overwrites).
   */
  updateMetadata?: boolean;
}

export type CollectionStandard = "erc721" | "erc1155";

/** One row of `collections`: a discovered collection + its own resumable cursor. */
export interface CollectionRecord {
  address: string;
  creator: string | null;
  name: string | null;
  category: string | null;
  /** Latest registry metadata URI seen (null until a registry event/re-read supplies it). */
  metadataUri: string | null;
  source: CollectionSource;
  /** Detected from watched logs: Transfer => erc721, TransferSingle/Batch => erc1155. */
  standard: CollectionStandard | null;
  active: boolean;
  discoveredBlock: string;
  lastIndexedBlock: string | null;
}

/** A Transfer log emitted by an individual collection contract. */
export interface CollectionTransferRecord extends TransferRecord {
  collection: string;
}

/** Current owner of one token in one collection, from its latest watched Transfer. */
export interface CollectionToken {
  collection: string;
  tokenId: string;
  owner: string;
  updatedBlock: string;
  updatedLogIndex: number;
  txHash: string;
}

/**
 * One ERC-1155 movement inside a TransferSingle (batchIndex 0) or one entry
 * of a TransferBatch (batchIndex = position in ids/values). Deduplicated by
 * (txHash, logIndex, batchIndex).
 */
export interface Collection1155TransferRecord {
  collection: string;
  operator: string;
  tokenId: string;
  from: string;
  to: string;
  value: string;
  blockNumber: string;
  txHash: string;
  logIndex: number;
  batchIndex: number;
}

/**
 * Current ERC-1155 balance of one owner for one token in one collection.
 * Balances are the sum of deduplicated transfer deltas, so replays cannot
 * double-count and backfills converge regardless of arrival order; the
 * updated* marker only moves forward in chain order. Zero rows are kept so
 * a sold-out holder reads 0 rather than unknown; the zero address (mint
 * source / burn sink) never gets a balance row.
 */
export interface Collection1155Balance {
  collection: string;
  tokenId: string;
  owner: string;
  balance: string;
  updatedBlock: string;
  updatedLogIndex: number;
  updatedBatchIndex: number;
  txHash: string;
}
