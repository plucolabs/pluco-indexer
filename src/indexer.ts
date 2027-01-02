import { createPublicClient, http, isAddress, parseAbiItem } from "viem";
import { base } from "viem/chains";
import { applyLog } from "./handlers.js";
import type { Repository } from "./types.js";

/**
 * Event definitions aligned to the unified pluco-core contracts
 * (src/PlucoStorefront.sol and src/PlucoMarketplace.sol).
 * test/events.test.ts checks every signature against the forge artifacts
 * when a sibling pluco-core build is present.
 */

// ---------------------------------------------------------- PlucoStorefront
export const RANGE_RESERVED = parseAbiItem(
  "event RangeReserved(uint256 indexed rangeId, bytes32 indexed voucherHash, address indexed creator, address buyer, uint256 rangeStart, uint256 rangeEnd, uint256 price, uint64 expiresAt)",
);
export const VOUCHER_INVALIDATED = parseAbiItem("event VoucherInvalidated(bytes32 indexed voucherHash)");
export const TRANSFER = parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)");
export const MINT = parseAbiItem(
  "event Mint(uint256 indexed tokenId, address indexed buyer, address indexed creator, uint256 price, uint256 fee)",
);
export const VOUCHER_REDEEMED = parseAbiItem(
  "event VoucherRedeemed(bytes32 indexed voucherHash, uint256 indexed rangeId, uint256 indexed tokenId, address buyer, address creator, uint256 price, uint256 fee)",
);
export const STOREFRONT_WITHDRAWN = parseAbiItem("event Withdrawn(address indexed account, uint256 amount)");
// Same signature on PlucoStorefront and PlucoCollection (withdrawTo).
export const WITHDRAWN_TO = parseAbiItem(
  "event WithdrawnTo(address indexed account, address indexed recipient, uint256 amount)",
);
export const VOUCHER_SIGNER_SET = parseAbiItem("event VoucherSignerSet(address voucherSigner)");
export const TREASURY_SET = parseAbiItem("event TreasurySet(address treasury)");
export const FEE_SET = parseAbiItem("event FeeSet(uint96 feeBps)");
export const ROYALTY_SET = parseAbiItem("event RoyaltySet(uint96 royaltyBps)");
export const APPROVAL = parseAbiItem("event Approval(address indexed owner, address indexed approved, uint256 indexed tokenId)");
export const APPROVAL_FOR_ALL = parseAbiItem("event ApprovalForAll(address indexed owner, address indexed operator, bool approved)");
export const OWNERSHIP_TRANSFERRED = parseAbiItem(
  "event OwnershipTransferred(address indexed previousOwner, address indexed newOwner)",
);
export const METADATA_UPDATE = parseAbiItem("event MetadataUpdate(uint256 _tokenId)");
export const BATCH_METADATA_UPDATE = parseAbiItem("event BatchMetadataUpdate(uint256 _fromTokenId, uint256 _toTokenId)");
export const EIP712_DOMAIN_CHANGED = parseAbiItem("event EIP712DomainChanged()");
// Same signature on PlucoStorefront and PlucoCollection.
export const CONTRACT_URI_UPDATED = parseAbiItem("event ContractURIUpdated(string uri)");

export const STOREFRONT_EVENTS = [
  RANGE_RESERVED,
  VOUCHER_INVALIDATED,
  TRANSFER,
  MINT,
  VOUCHER_REDEEMED,
  STOREFRONT_WITHDRAWN,
  WITHDRAWN_TO,
  VOUCHER_SIGNER_SET,
  TREASURY_SET,
  FEE_SET,
  ROYALTY_SET,
  APPROVAL,
  APPROVAL_FOR_ALL,
  OWNERSHIP_TRANSFERRED,
  METADATA_UPDATE,
  BATCH_METADATA_UPDATE,
  EIP712_DOMAIN_CHANGED,
  CONTRACT_URI_UPDATED,
] as const;

// --------------------------------------------------------- PlucoMarketplace
export const LISTED = parseAbiItem(
  "event Listed(uint256 indexed listingId, address indexed collection, uint256 indexed tokenId, address seller, uint256 price, address paymentToken)",
);
export const PRICE_UPDATED = parseAbiItem(
  "event PriceUpdated(uint256 indexed listingId, uint256 price, address paymentToken)",
);
export const DELISTED = parseAbiItem("event Delisted(uint256 indexed listingId)");
export const SOLD = parseAbiItem(
  "event Sold(uint256 indexed listingId, address indexed buyer, uint256 price, uint256 royalty, uint256 fee, address paymentToken)",
);
export const OFFER_MADE = parseAbiItem(
  "event OfferMade(uint256 indexed offerId, address indexed collection, uint256 indexed tokenId, address bidder, uint256 amount, uint64 expiresAt, address paymentToken)",
);
export const OFFER_CANCELLED = parseAbiItem("event OfferCancelled(uint256 indexed offerId)");
export const OFFER_EXPIRED = parseAbiItem("event OfferExpired(uint256 indexed offerId)");
export const OFFER_ACCEPTED = parseAbiItem(
  "event OfferAccepted(uint256 indexed offerId, address indexed seller, uint256 amount, uint256 royalty, uint256 fee, address paymentToken)",
);
export const MARKETPLACE_WITHDRAWN = parseAbiItem(
  "event Withdrawn(address indexed account, uint256 amount, address paymentToken)",
);
export const MARKETPLACE_WITHDRAWN_TO = parseAbiItem(
  "event WithdrawnTo(address indexed account, address indexed recipient, uint256 amount, address paymentToken)",
);
export const REGISTRY_SET = parseAbiItem("event RegistrySet(address registry)");
export const PAYMENT_TOKEN_SET = parseAbiItem("event PaymentTokenSet(address indexed paymentToken, bool allowed)");
export const PAUSED = parseAbiItem("event Paused(address account)");
export const UNPAUSED = parseAbiItem("event Unpaused(address account)");

export const MARKETPLACE_EVENTS = [
  LISTED,
  PRICE_UPDATED,
  DELISTED,
  SOLD,
  OFFER_MADE,
  OFFER_CANCELLED,
  OFFER_EXPIRED,
  OFFER_ACCEPTED,
  MARKETPLACE_WITHDRAWN,
  MARKETPLACE_WITHDRAWN_TO,
  REGISTRY_SET,
  TREASURY_SET,
  FEE_SET,
  PAYMENT_TOKEN_SET,
  OWNERSHIP_TRANSFERRED,
  PAUSED,
  UNPAUSED,
] as const;

// ------------------------------------------------------------- PlucoRegistry
export const COLLECTION_REGISTERED = parseAbiItem(
  "event CollectionRegistered(address indexed collection, address indexed artist, string name, string category)",
);
export const COLLECTION_STATUS_CHANGED = parseAbiItem("event CollectionStatusChanged(address indexed collection, bool active)");
export const COLLECTION_METADATA_UPDATED = parseAbiItem("event CollectionMetadataUpdated(address indexed collection, string metadataURI)");
// setNameCategory emits this with the new name/category in the log (and
// still emits CollectionMetadataUpdated as a re-read signal for older
// indexers). Watching a topic the deployed registry never emits is
// harmless, so this is safe ahead of that core version deploying.
export const COLLECTION_NAME_CATEGORY_UPDATED = parseAbiItem(
  "event CollectionNameCategoryUpdated(address indexed collection, string name, string category)",
);
export const COLLECTION_ARTIST_CHANGED = parseAbiItem(
  "event CollectionArtistChanged(address indexed collection, address indexed previousArtist, address indexed newArtist)",
);
export const REGISTRAR_SET = parseAbiItem("event RegistrarSet(address indexed registrar, bool authorized)");
/**
 * Registry `get(collection)` re-read. `setNameCategory` emits only
 * CollectionMetadataUpdated(collection, metadataURI) — the new name/category
 * are not in the log — so the poller re-reads the registry row to pick them
 * up (also fills metadataURI on CollectionRegistered, which omits it).
 */
export const REGISTRY_GET = parseAbiItem(
  "function get(address collection) view returns ((address collection, address artist, string name, string category, string metadataURI, uint64 registeredAt, bool active))",
);

export const REGISTRY_EVENTS = [
  COLLECTION_REGISTERED,
  COLLECTION_STATUS_CHANGED,
  COLLECTION_METADATA_UPDATED,
  COLLECTION_NAME_CATEGORY_UPDATED,
  COLLECTION_ARTIST_CHANGED,
  REGISTRAR_SET,
  OWNERSHIP_TRANSFERRED,
] as const;

// -------------------------------------------------------------- PlucoFactory
export const COLLECTION_CREATED = parseAbiItem(
  "event CollectionCreated(address indexed collection, address indexed creator, string name, string symbol)",
);

export const FACTORY_EVENTS = [COLLECTION_CREATED, TREASURY_SET, FEE_SET, OWNERSHIP_TRANSFERRED] as const;

// ------------------------------------------------------------ ERC-1155
export const TRANSFER_SINGLE = parseAbiItem(
  "event TransferSingle(address indexed operator, address indexed from, address indexed to, uint256 id, uint256 value)",
);
export const TRANSFER_BATCH = parseAbiItem(
  "event TransferBatch(address indexed operator, address indexed from, address indexed to, uint256[] ids, uint256[] values)",
);

// ---------------------------------------------------------- PlucoCollection
export const SALE_TOGGLED = parseAbiItem("event SaleToggled(bool open)");
export const PROVENANCE_COMMITTED = parseAbiItem("event ProvenanceCommitted(string provenanceHash)");
export const ART_MINTED = parseAbiItem("event ArtMinted(address indexed to, uint256 indexed tokenId, string uri)");
export const FEE_ACCRUED = parseAbiItem("event FeeAccrued(address indexed treasury, uint256 amount)");
// Collection fee/treasury are immutable at deploy (no TreasurySet/FeeSet);
// the default royalty is the one owner-adjustable split left.
export const DEFAULT_ROYALTY_UPDATED = parseAbiItem(
  "event DefaultRoyaltyUpdated(address indexed receiver, uint96 feeBps)",
);
export const PROCEEDS_WITHDRAWN = parseAbiItem("event ProceedsWithdrawn(address indexed recipient, uint256 amount)");
export const URI_UPDATED = parseAbiItem("event URI(string value, uint256 indexed id)");

/**
 * Logs watched on every discovered collection contract: ERC-721 Transfer,
 * ERC-1155 TransferSingle/TransferBatch/URI, and the PlucoCollection
 * admin/mint events (recorded verbatim in contract_events with source
 * "collection"), so both standards and collection lifecycle are indexed
 * under the same discovery sources and per-collection cursors. This is
 * every event PlucoCollection can emit, plus the ERC-1155 set.
 */
export const COLLECTION_EVENTS = [
  TRANSFER,
  TRANSFER_SINGLE,
  TRANSFER_BATCH,
  URI_UPDATED,
  CONTRACT_URI_UPDATED,
  SALE_TOGGLED,
  PROVENANCE_COMMITTED,
  ART_MINTED,
  FEE_ACCRUED,
  DEFAULT_ROYALTY_UPDATED,
  PROCEEDS_WITHDRAWN,
  STOREFRONT_WITHDRAWN,
  WITHDRAWN_TO,
  APPROVAL,
  APPROVAL_FOR_ALL,
  OWNERSHIP_TRANSFERRED,
  METADATA_UPDATE,
  BATCH_METADATA_UPDATE,
] as const;

// ------------------------------------------------- PlucoCreatorAttestation
export const CREATOR_CLAIMED = parseAbiItem(
  "event CreatorClaimed(bytes32 indexed claimId, address indexed collection, uint256 indexed tokenId, address creator, bytes32 statementHash, bytes32 contentHash, uint64 validUntil, uint256 nonce, string evidenceURI)",
);
export const CREATOR_CLAIM_REVOKED = parseAbiItem("event CreatorClaimRevoked(bytes32 indexed claimId, address indexed creator)");
export const CREATOR_CLAIM_SUPERSEDED = parseAbiItem("event CreatorClaimSuperseded(bytes32 indexed previousClaimId, bytes32 indexed newClaimId)");
export const CREATOR_CLAIM_REPORTED = parseAbiItem(
  "event CreatorClaimReported(bytes32 indexed claimId, address indexed reporter, bytes32 reasonHash, string evidenceURI, uint64 reportedAt)",
);

export const ATTESTATION_EVENTS = [
  CREATOR_CLAIMED,
  CREATOR_CLAIM_REVOKED,
  CREATOR_CLAIM_SUPERSEDED,
  CREATOR_CLAIM_REPORTED,
  EIP712_DOMAIN_CHANGED,
] as const;

export interface IndexerConfig {
  rpcUrl: string;
  /** PlucoStorefront address (required). */
  storefrontAddress: `0x${string}`;
  /** PlucoMarketplace address; when set, its events are indexed in the same pass/cursor. */
  marketplaceAddress?: `0x${string}`;
  /** PlucoRegistry address; CollectionRegistered discovers collections to watch. */
  registryAddress?: `0x${string}`;
  /** PlucoFactory address; CollectionCreated discovers collections to watch. */
  factoryAddress?: `0x${string}`;
  /** PlucoCreatorAttestation address; claim events are recorded in contract_events. */
  attestationAddress?: `0x${string}`;
  /** Extra collection contracts (ERC-721 or ERC-1155) to watch, beyond discovered ones. */
  collectionAddresses?: `0x${string}`[];
  startBlock: bigint;
  chunkSize: bigint;
  /** Blocks to stay behind head so shallow reorgs settle before indexing (default 0). */
  confirmations?: bigint;
  /** Base delay for rate-limit/timeout retries, doubled per attempt (default 500ms). */
  retryDelayMs?: number;
  /** Max retries for rate-limit/timeout getLogs failures (default 5). */
  maxRetries?: number;
}

export function createPublicBaseClient(rpcUrl: string) {
  // Own retry/backoff lives in getLogsResilient; disable viem's so a
  // rate-limited RPC is not retried twice per attempt, and bound each
  // request so a hung RPC cannot stall the poll loop forever.
  return createPublicClient({ chain: base, transport: http(rpcUrl, { timeout: 30_000, retryCount: 0 }) });
}

export type IndexerClient = ReturnType<typeof createPublicBaseClient>;

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

function assertConfig(config: IndexerConfig): void {
  let rpc: URL;
  try {
    rpc = new URL(config.rpcUrl);
  } catch {
    throw new Error("Invalid rpcUrl: expected an http(s) URL");
  }
  if (rpc.protocol !== "http:" && rpc.protocol !== "https:") {
    throw new Error("Invalid rpcUrl: expected an http(s) URL");
  }
  const named: Array<[string, string | undefined]> = [
    ["storefrontAddress", config.storefrontAddress],
    ["marketplaceAddress", config.marketplaceAddress],
    ["registryAddress", config.registryAddress],
    ["factoryAddress", config.factoryAddress],
    ["attestationAddress", config.attestationAddress],
  ];
  const seen = new Map<string, string>();
  for (const [name, value] of named) {
    if (value === undefined) continue;
    if (!isAddress(value, { strict: false })) {
      throw new Error(`Invalid ${name}: expected a 20-byte hex address`);
    }
    if (value.toLowerCase() === ZERO_ADDRESS) {
      throw new Error(`Invalid ${name}: the zero address is not a deployed contract`);
    }
    const previous = seen.get(value.toLowerCase());
    if (previous) throw new Error(`Invalid ${name}: same address as ${previous}; each core contract needs its own address`);
    seen.set(value.toLowerCase(), name);
  }
  for (const address of config.collectionAddresses ?? []) {
    if (!isAddress(address, { strict: false })) {
      throw new Error("Invalid collectionAddresses: expected 20-byte hex addresses");
    }
    if (address.toLowerCase() === ZERO_ADDRESS) {
      throw new Error("Invalid collectionAddresses: the zero address is not a deployed contract");
    }
    const clash = seen.get(address.toLowerCase());
    if (clash) {
      throw new Error(`Invalid collectionAddresses: ${address} is already configured as ${clash} and is indexed as that contract, not as a collection`);
    }
  }
  if (config.confirmations !== undefined && (typeof config.confirmations !== "bigint" || config.confirmations < 0n)) {
    throw new Error("Invalid confirmations: expected a non-negative bigint");
  }
  if (typeof config.startBlock !== "bigint" || config.startBlock < 0n) {
    throw new Error("Invalid startBlock: expected a non-negative bigint");
  }
  // A zero/negative chunk would never advance the cursor.
  if (typeof config.chunkSize !== "bigint" || config.chunkSize <= 0n) {
    throw new Error("Invalid chunkSize: expected a positive bigint");
  }
  if (config.maxRetries !== undefined && (!Number.isSafeInteger(config.maxRetries) || config.maxRetries < 0 || config.maxRetries > 10)) {
    throw new Error("Invalid maxRetries: expected an integer between 0 and 10");
  }
  // Cap below setTimeout's 2^31-1 overflow, which would fire immediately
  // and turn backoff into a busy retry loop.
  if (config.retryDelayMs !== undefined && (!Number.isFinite(config.retryDelayMs) || config.retryDelayMs < 0 || config.retryDelayMs > 60_000)) {
    throw new Error("Invalid retryDelayMs: expected a number between 0 and 60000");
  }
}

interface GetLogsParams {
  address: `0x${string}` | `0x${string}`[];
  events: never;
  fromBlock: bigint;
  toBlock: bigint;
}

function errorText(error: unknown): string {
  const parts: string[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current !== null && current !== undefined; depth += 1) {
    if (current instanceof Error) {
      parts.push(current.message);
      const tagged = current as { status?: unknown; code?: unknown; cause?: unknown };
      if (tagged.status !== undefined) parts.push(String(tagged.status));
      if (tagged.code !== undefined) parts.push(String(tagged.code));
      current = tagged.cause;
    } else {
      parts.push(String(current));
      break;
    }
  }
  return parts.join(" ").toLowerCase();
}

const RANGE_ERROR = /block range|range too|too many (results|logs)|result limit|exceeds.*limit|maximum.*blocks|query returned more/;
const RETRYABLE_ERROR = /429|rate.?limit|too many requests|timeout|timed out|temporarily|econnreset|etimedout|502|503|504/;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Retry one RPC call on rate-limit/timeout/transient failures with the
 * same classification and backoff as getLogs. A one-shot RUN_ONCE job
 * must not lose its whole 15-minute slot to a single 429 from
 * getBlockNumber or a registry re-read.
 */
async function rpcWithRetry<T>(config: IndexerConfig, operation: () => Promise<T>): Promise<T> {
  const maxRetries = config.maxRetries ?? 5;
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      if (!RETRYABLE_ERROR.test(errorText(error)) || attempt >= maxRetries) throw error;
      await sleep((config.retryDelayMs ?? 500) * 2 ** attempt);
    }
  }
}

/**
 * getLogs that survives real RPC behavior: oversized ranges are halved
 * recursively (public Base RPC caps range/results), and rate-limit/timeout
 * failures retry with exponential backoff. Other errors propagate so the
 * cursor never advances past unindexed blocks.
 */
async function getLogsResilient(
  client: IndexerClient,
  params: GetLogsParams,
  config: IndexerConfig,
  attempt = 0,
): Promise<Array<Record<string, unknown>>> {
  try {
    return (await client.getLogs(params as never)) as Array<Record<string, unknown>>;
  } catch (error) {
    const text = errorText(error);
    if (RANGE_ERROR.test(text) && params.fromBlock < params.toBlock) {
      const mid = params.fromBlock + (params.toBlock - params.fromBlock) / 2n;
      const first = await getLogsResilient(client, { ...params, toBlock: mid }, config);
      const second = await getLogsResilient(client, { ...params, fromBlock: mid + 1n }, config);
      return [...first, ...second];
    }
    // One dense block can still exceed the RPC result cap; split the event
    // set so each call returns fewer logs instead of stalling forever.
    const events = params.events as unknown as unknown[];
    if (RANGE_ERROR.test(text) && Array.isArray(events) && events.length > 1) {
      const mid = Math.floor(events.length / 2);
      const first = await getLogsResilient(client, { ...params, events: events.slice(0, mid) as never }, config);
      const second = await getLogsResilient(client, { ...params, events: events.slice(mid) as never }, config);
      return [...first, ...second];
    }
    const maxRetries = config.maxRetries ?? 5;
    if (RETRYABLE_ERROR.test(text) && attempt < maxRetries) {
      await sleep((config.retryDelayMs ?? 500) * 2 ** attempt);
      return getLogsResilient(client, params, config, attempt + 1);
    }
    throw error;
  }
}

function knownAddresses(config: IndexerConfig): Set<string> {
  return new Set(
    [config.storefrontAddress, config.marketplaceAddress, config.registryAddress, config.factoryAddress, config.attestationAddress]
      .filter(Boolean)
      .map((a) => (a as string).toLowerCase()),
  );
}

function decodeLogs(
  logs: Array<Record<string, unknown>>,
  source: "storefront" | "marketplace" | "registry" | "factory" | "collection" | "attestation",
  fallbackAddress: string,
  config: IndexerConfig,
): Array<Parameters<typeof applyLog>[1]> {
  const decoded: Array<Parameters<typeof applyLog>[1]> = [];
  for (const log of logs) {
    if (!log.eventName) continue;
    // Pending/unmined logs carry null block/log identity; applying them at
    // block 0 would corrupt state and dedupe keys, so skip until mined.
    if (typeof log.blockNumber !== "bigint" || typeof log.logIndex !== "number" || !log.transactionHash) continue;
    // A collection log without its emitting address cannot be attributed.
    if (source === "collection" && !log.address) continue;
    decoded.push({
      eventName: log.eventName as string,
      args: (log.args ?? {}) as Record<string, unknown>,
      blockNumber: log.blockNumber,
      transactionHash: log.transactionHash as string,
      logIndex: log.logIndex,
      source,
      address: (log.address as string | undefined) ?? fallbackAddress,
      removed: log.removed === true,
      startBlock: config.startBlock,
      knownAddresses: knownAddresses(config),
    });
  }
  return decoded;
}

type RegistryCollection = NonNullable<Parameters<typeof applyLog>[1]["registryCollection"]>;

/** Normalize a viem tuple return (named object or positional array); null for an unregistered/zero row. */
function normalizeRegistryCollection(raw: unknown): RegistryCollection | null {
  const row = raw as Record<string, unknown> | unknown[] | null;
  if (!row || typeof row !== "object") return null;
  const field = (name: string, index: number): unknown =>
    Array.isArray(row) ? row[index] : (row as Record<string, unknown>)[name];
  const collection = field("collection", 0);
  if (typeof collection !== "string" || collection.toLowerCase() === ZERO_ADDRESS) return null;
  const text = (value: unknown): string | null => (typeof value === "string" ? value : null);
  return {
    artist: text(field("artist", 1)),
    name: text(field("name", 2)),
    category: text(field("category", 3)),
    metadataUri: text(field("metadataURI", 4)),
  };
}

/**
 * Attach a registry re-read to CollectionRegistered /
 * CollectionMetadataUpdated logs. setNameCategory emits the latter with
 * only the (unchanged) metadataURI, so name/category can only be picked
 * up by reading `get(collection)` back; CollectionRegistered likewise
 * omits metadataURI. Reads happen at the confirmed head (recent state,
 * no archive node needed even when backfilling old chunks — the row's
 * current values are the final ones, and every later metadata log in
 * chain order re-reads again), falling back to latest if the RPC has
 * pruned that block. A failed re-read throws before any log of the chunk
 * is applied, so the cursor never advances past a stale name/category.
 * Clients without readContract (unit fakes) skip enrichment; the real
 * viem client always has it.
 */
async function enrichRegistryLogs(
  client: IndexerClient,
  config: IndexerConfig,
  decoded: Array<Parameters<typeof applyLog>[1]>,
  head: bigint,
): Promise<void> {
  if (!config.registryAddress) return;
  const readContract = (client as { readContract?: unknown }).readContract;
  if (typeof readContract !== "function") return;
  const wanted = new Map<string, string>();
  for (const log of decoded) {
    if (log.source !== "registry") continue;
    if (log.eventName !== "CollectionRegistered" && log.eventName !== "CollectionMetadataUpdated") continue;
    const collection = log.args.collection;
    if (typeof collection !== "string" || !isAddress(collection, { strict: false })) continue;
    wanted.set(collection.toLowerCase(), collection);
  }
  const cache = new Map<string, RegistryCollection | null>();
  const readOne = async (collection: string): Promise<void> => {
    const params = {
      address: config.registryAddress,
      abi: [REGISTRY_GET],
      functionName: "get",
      args: [collection as `0x${string}`],
    };
    let raw: unknown;
    try {
      raw = await rpcWithRetry(config, () =>
        (readContract as (p: unknown) => Promise<unknown>).call(client, { ...params, blockNumber: head }),
      );
    } catch {
      raw = await rpcWithRetry(config, () =>
        (readContract as (p: unknown) => Promise<unknown>).call(client, params),
      );
    }
    cache.set(collection.toLowerCase(), normalizeRegistryCollection(raw));
  };
  // Bounded parallelism: a chunk registering many collections must not
  // serialize one RPC round-trip per collection, nor burst unbounded.
  const collections = [...wanted.values()];
  for (let i = 0; i < collections.length; i += 10) {
    await Promise.all(collections.slice(i, i + 10).map(readOne));
  }
  for (const log of decoded) {
    if (log.source !== "registry") continue;
    if (log.eventName !== "CollectionRegistered" && log.eventName !== "CollectionMetadataUpdated") continue;
    const collection = log.args.collection;
    if (typeof collection !== "string" || !isAddress(collection, { strict: false })) continue;
    log.registryCollection = cache.get(collection.toLowerCase()) ?? null;
  }
}

function sortDecoded(decoded: Array<Parameters<typeof applyLog>[1]>): void {
  decoded.sort((a, b) => {
    const byBlock = Number((a.blockNumber ?? 0n) - (b.blockNumber ?? 0n));
    return byBlock !== 0 ? byBlock : (a.logIndex ?? 0) - (b.logIndex ?? 0);
  });
}

/**
 * Watch Transfer logs on every discovered/configured collection contract.
 * Each collection has its own resumable cursor (`collections.last_indexed_block`);
 * collections sharing a cursor are fetched in one batched getLogs call.
 * Secondary-sale transfers therefore rewrite `collection_tokens.owner`.
 */
async function pollCollections(
  repo: Repository,
  client: IndexerClient,
  config: IndexerConfig,
  head: bigint,
): Promise<void> {
  if (head < 0n) return; // confirmations beyond head: nothing is confirmed yet
  const known = knownAddresses(config);
  // One collections read per poll, with cursors tracked locally as chunks
  // land. Re-reading every collection row per chunk (the old loop) made
  // backfill cost O(chunks x collections) database reads and kept
  // scale-to-zero Postgres awake; the pending set cannot grow during
  // this pass, since collection logs never discover new collections.
  const tracked = new Map<string, bigint>();
  for (const collection of await repo.getCollections()) {
    if (known.has(collection.address.toLowerCase())) continue;
    tracked.set(
      collection.address.toLowerCase(),
      collection.lastIndexedBlock === null ? config.startBlock - 1n : BigInt(collection.lastIndexedBlock),
    );
  }
  // Only write rows that are missing: re-ensuring every configured
  // collection on every poll is a database write per poll.
  for (const address of config.collectionAddresses ?? []) {
    const key = address.toLowerCase();
    if (known.has(key) || tracked.has(key)) continue;
    await repo.ensureCollection({
      address,
      creator: null,
      name: null,
      category: null,
      source: "config",
      discoveredBlock: config.startBlock.toString(),
      startBlock: config.startBlock.toString(),
    });
    tracked.set(key, config.startBlock - 1n);
  }

  for (;;) {
    const pending = [...tracked.entries()].filter(([, cursor]) => cursor < head);
    if (pending.length === 0) return;
    const minCursor = pending.reduce((min, [, cursor]) => (cursor < min ? cursor : min), pending[0][1]);
    const group = pending.filter(([, cursor]) => cursor === minCursor).map(([address]) => address);
    const from = minCursor + 1n;
    const to = from + config.chunkSize - 1n > head ? head : from + config.chunkSize - 1n;
    // Cap addresses per getLogs call: RPCs reject very large address arrays,
    // and one oversized request must not stall every collection behind it.
    for (let i = 0; i < group.length; i += 50) {
      const batch = group.slice(i, i + 50);
      const addresses = batch as `0x${string}`[];
      const logs = await getLogsResilient(
        client,
        { address: addresses.length === 1 ? addresses[0] : addresses, events: COLLECTION_EVENTS as never, fromBlock: from, toBlock: to },
        config,
      );
      const decoded = decodeLogs(logs, "collection", addresses[0], config);
      sortDecoded(decoded);
      for (const log of decoded) await applyLog(repo, log);
      for (const address of batch) {
        await repo.setCollectionCursor(address, to);
        tracked.set(address, to);
      }
    }
  }
}

export async function pollOnce(
  repo: Repository,
  client: IndexerClient,
  config: IndexerConfig,
  latestBlock?: bigint,
): Promise<bigint> {
  assertConfig(config);
  const headRaw = latestBlock ?? (await rpcWithRetry(config, () => client.getBlockNumber()));
  const confirmations = config.confirmations ?? 0n;
  // Negative when no block has enough confirmations yet: index nothing
  // rather than pretending genesis is confirmed.
  const head = headRaw - confirmations;
  const cursor = await repo.getCursor();
  let from = cursor === null ? config.startBlock : cursor + 1n;

  if (from <= head) {
    const targets = [
      { source: "storefront" as const, address: config.storefrontAddress, events: STOREFRONT_EVENTS },
      ...(config.marketplaceAddress
        ? [{ source: "marketplace" as const, address: config.marketplaceAddress, events: MARKETPLACE_EVENTS }]
        : []),
      ...(config.registryAddress
        ? [{ source: "registry" as const, address: config.registryAddress, events: REGISTRY_EVENTS }]
        : []),
      ...(config.factoryAddress
        ? [{ source: "factory" as const, address: config.factoryAddress, events: FACTORY_EVENTS }]
        : []),
      ...(config.attestationAddress
        ? [{ source: "attestation" as const, address: config.attestationAddress, events: ATTESTATION_EVENTS }]
        : []),
    ];

    while (from <= head) {
      const to = from + config.chunkSize - 1n > head ? head : from + config.chunkSize - 1n;
      const decoded: Array<Parameters<typeof applyLog>[1]> = [];

      for (const target of targets) {
        const logs = await getLogsResilient(
          client,
          { address: target.address, events: target.events as never, fromBlock: from, toBlock: to },
          config,
        );
        decoded.push(...decodeLogs(logs, target.source, target.address, config));
      }

      // Apply in chain order across contracts (logIndex is global per
      // block), so e.g. Listed lands before its Sold in the same chunk.
      sortDecoded(decoded);
      await enrichRegistryLogs(client, config, decoded, head);
      for (const log of decoded) await applyLog(repo, log);

      await repo.setCursor(to);
      from = to + 1n;
    }
  }

  // Collections discovered above (or lagging from earlier polls) catch up
  // under their own cursors; a failure here leaves their cursors untouched.
  await pollCollections(repo, client, config, head);

  // The block indexing targeted (head minus confirmations); may be behind
  // the stored cursor or negative before enough confirmations exist.
  return head;
}
