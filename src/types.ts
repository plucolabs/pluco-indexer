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
  getSalesByCreator(creator: string): Promise<SaleRecord[]>;
  getListings(): Promise<Listing[]>;
  upsertMarketListing(listing: MarketListingRecord): Promise<void>;
  updateMarketListingPrice(listingId: string, price: string, paymentToken: string, blockNumber: string, txHash: string): Promise<void>;
  closeMarketListing(listingId: string, blockNumber: string, txHash: string): Promise<void>;
  upsertMarketOffer(offer: MarketOfferRecord): Promise<void>;
  closeMarketOffer(offerId: string, status: Exclude<MarketOfferStatus, "active">, blockNumber: string, txHash: string): Promise<void>;
  recordMarketSale(sale: MarketSaleRecord): Promise<void>;
  recordContractEvent(event: ContractEventRecord): Promise<void>;
  ensureCollection(collection: EnsureCollectionRecord): Promise<void>;
  setCollectionActive(address: string, active: boolean): Promise<void>;
  getCollections(): Promise<CollectionRecord[]>;
  setCollectionCursor(address: string, block: bigint): Promise<void>;
  recordCollectionTransfer(transfer: CollectionTransferRecord): Promise<void>;
  revertCollectionTransfer(txHash: string, logIndex: number): Promise<void>;
  getCollectionToken(collection: string, tokenId: string): Promise<CollectionToken | null>;
  getCollectionTokens(collection: string): Promise<CollectionToken[]>;
  getMarketListings(): Promise<MarketListingRecord[]>;
  getMarketOffers(): Promise<MarketOfferRecord[]>;
  getMarketSales(): Promise<MarketSaleRecord[]>;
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
 * (Withdrawn, FeeSet, TreasurySet, RoyaltySet, VoucherSignerSet,
 * RegistrySet, PaymentTokenSet, OwnershipTransferred, Paused, Unpaused,
 * approvals, metadata updates) recorded verbatim with their source.
 */
export interface ContractEventRecord {
  source: "storefront" | "marketplace" | "registry" | "factory" | "collection";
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
}

/** One row of `collections`: a discovered ERC-721 collection + its own resumable cursor. */
export interface CollectionRecord {
  address: string;
  creator: string | null;
  name: string | null;
  category: string | null;
  source: CollectionSource;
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
