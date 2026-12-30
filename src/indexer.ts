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
  "event RangeReserved(uint256 indexed rangeId, bytes32 indexed voucherHash, address indexed creator, uint256 rangeStart, uint256 rangeEnd, uint256 price, uint64 expiresAt)",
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

export const STOREFRONT_EVENTS = [
  RANGE_RESERVED,
  VOUCHER_INVALIDATED,
  TRANSFER,
  MINT,
  VOUCHER_REDEEMED,
  STOREFRONT_WITHDRAWN,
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
  REGISTRY_SET,
  TREASURY_SET,
  FEE_SET,
  PAYMENT_TOKEN_SET,
  OWNERSHIP_TRANSFERRED,
  PAUSED,
  UNPAUSED,
] as const;

export interface IndexerConfig {
  rpcUrl: string;
  /** PlucoStorefront address (required). */
  storefrontAddress: `0x${string}`;
  /** PlucoMarketplace address; when set, its events are indexed in the same pass/cursor. */
  marketplaceAddress?: `0x${string}`;
  startBlock: bigint;
  chunkSize: bigint;
}

export function createPublicBaseClient(rpcUrl: string) {
  return createPublicClient({ chain: base, transport: http(rpcUrl) });
}

export type IndexerClient = ReturnType<typeof createPublicBaseClient>;

function assertConfig(config: IndexerConfig): void {
  if (!isAddress(config.storefrontAddress, { strict: false })) {
    throw new Error("Invalid storefrontAddress: expected a 20-byte hex address");
  }
  if (config.marketplaceAddress !== undefined && !isAddress(config.marketplaceAddress, { strict: false })) {
    throw new Error("Invalid marketplaceAddress: expected a 20-byte hex address");
  }
  if (typeof config.startBlock !== "bigint" || config.startBlock < 0n) {
    throw new Error("Invalid startBlock: expected a non-negative bigint");
  }
  // A zero/negative chunk would never advance the cursor.
  if (typeof config.chunkSize !== "bigint" || config.chunkSize <= 0n) {
    throw new Error("Invalid chunkSize: expected a positive bigint");
  }
}

export async function pollOnce(
  repo: Repository,
  client: IndexerClient,
  config: IndexerConfig,
  latestBlock?: bigint,
): Promise<bigint> {
  assertConfig(config);
  const head = latestBlock ?? (await client.getBlockNumber());
  const cursor = await repo.getCursor();
  let from = cursor === null ? config.startBlock : cursor + 1n;
  if (from > head) return head;

  const targets = [
    { source: "storefront" as const, address: config.storefrontAddress, events: STOREFRONT_EVENTS },
    ...(config.marketplaceAddress
      ? [{ source: "marketplace" as const, address: config.marketplaceAddress, events: MARKETPLACE_EVENTS }]
      : []),
  ];

  while (from <= head) {
    const to = from + config.chunkSize - 1n > head ? head : from + config.chunkSize - 1n;
    const decoded: Array<Parameters<typeof applyLog>[1]> = [];

    for (const target of targets) {
      const logs = await client.getLogs({
        address: target.address,
        events: target.events as never,
        fromBlock: from,
        toBlock: to,
      });
      for (const log of logs as Array<Record<string, unknown>>) {
        if (!log.eventName) continue;
        decoded.push({
          eventName: log.eventName as string,
          args: (log.args ?? {}) as Record<string, unknown>,
          blockNumber: (log.blockNumber as bigint | null) ?? null,
          transactionHash: (log.transactionHash as string | null) ?? "",
          logIndex: (log.logIndex as number | null) ?? null,
          source: target.source,
          address: target.address,
        });
      }
    }

    // Apply in chain order across both contracts (logIndex is global per
    // block), so e.g. Listed lands before its Sold in the same chunk.
    decoded.sort((a, b) => {
      const byBlock = Number((a.blockNumber ?? 0n) - (b.blockNumber ?? 0n));
      return byBlock !== 0 ? byBlock : (a.logIndex ?? 0) - (b.logIndex ?? 0);
    });
    for (const log of decoded) await applyLog(repo, log);

    await repo.setCursor(to);
    from = to + 1n;
  }

  return head;
}
