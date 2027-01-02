import type { Repository } from "./types.js";

export interface DecodedLog {
  eventName: string;
  args: Record<string, unknown>;
  blockNumber: bigint | null;
  transactionHash: string;
  logIndex: number | null;
  /** Which unified contract emitted the log; set by the poller. */
  source?: "storefront" | "marketplace" | "registry" | "factory" | "collection" | "attestation";
  /** Lowercase addresses of the configured core contracts; discovery skips them (e.g. a Listed storefront token must not become a watched collection). */
  knownAddresses?: ReadonlySet<string>;
  /** True when the RPC reports the log as removed by a reorg. */
  removed?: boolean;
  /** Operator start block; newly discovered collections scan transfers from here. */
  startBlock?: bigint;
  /** Emitting contract address, when known. */
  address?: string;
  /**
   * Registry row re-read by the poller for CollectionRegistered /
   * CollectionMetadataUpdated. setNameCategory's log carries neither the
   * new name nor category (only the unchanged metadataURI), so without
   * this re-read the stored name/category would stay stale forever.
   */
  registryCollection?: {
    artist: string | null;
    name: string | null;
    category: string | null;
    metadataUri: string | null;
  } | null;
}

/**
 * Admin/auxiliary events recorded verbatim in `contract_events` with their
 * source, since several names (Withdrawn, WithdrawnTo, FeeSet, TreasurySet,
 * OwnershipTransferred) exist on both PlucoStorefront and PlucoMarketplace
 * with different argument shapes.
 */
export const CONTRACT_EVENT_NAMES = new Set([
  "Withdrawn",
  "WithdrawnTo",
  "VoucherSignerSet",
  "TreasurySet",
  "FeeSet",
  "RoyaltySet",
  "RegistrySet",
  "PaymentTokenSet",
  "OwnershipTransferred",
  "Paused",
  "Unpaused",
  "Approval",
  "ApprovalForAll",
  "MetadataUpdate",
  "BatchMetadataUpdate",
  "EIP712DomainChanged",
  "CollectionMetadataUpdated",
  "CollectionArtistChanged",
  "CollectionStatusChanged",
  "CollectionNameCategoryUpdated",
  "RegistrarSet",
  // PlucoCollection admin/mint events, watched on discovered collections.
  "ContractURIUpdated",
  "SaleToggled",
  "ProvenanceCommitted",
  "ArtMinted",
  "FeeAccrued",
  "DefaultRoyaltyUpdated",
  "ProceedsWithdrawn",
  // ERC-1155 metadata updates on watched collections.
  "URI",
  // PlucoCreatorAttestation events.
  "CreatorClaimed",
  "CreatorClaimRevoked",
  "CreatorClaimSuperseded",
  "CreatorClaimReported",
]);

const s = (v: unknown): string => String(v ?? "");
const opt = (v: unknown): string | null => (v === undefined || v === null ? null : String(v));

/** Numeric event fields must be unsigned integers; anything else is a malformed log and must fail loudly instead of writing "" into a NUMERIC column. */
function num(log: DecodedLog, field: string): string {
  const value = s(log.args[field]);
  if (!/^\d+$/.test(value)) {
    throw new Error(`Malformed ${log.eventName} log ${log.transactionHash}:${log.logIndex ?? 0}: ${field} is not an unsigned integer (${JSON.stringify(value)})`);
  }
  return value;
}

/** Verbatim contract-event args: primitives as strings, arrays/objects as JSON. */
function stringifyArgs(args: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(args)) {
    out[key] = value !== null && typeof value === "object" ? JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? v.toString() : v)) : s(value);
  }
  return out;
}

export async function applyLog(repo: Repository, log: DecodedLog): Promise<void> {
  const blockNumber = s(log.blockNumber ?? 0n);
  const logIndex = log.logIndex ?? 0;
  const collectionStart = s(log.startBlock ?? log.blockNumber ?? 0n);
  const discover = async (
    address: unknown,
    source: "registry" | "factory" | "marketplace",
    creator: unknown,
    name: unknown,
    category: unknown,
    options: { updateCreator?: boolean; metadataUri?: string | null; updateMetadata?: boolean } = {},
  ): Promise<void> => {
    const addr = s(address);
    if (!/^0x[0-9a-fA-F]{40}$/.test(addr)) return;
    if (log.knownAddresses?.has(addr.toLowerCase())) return;
    await repo.ensureCollection({
      address: addr,
      creator: opt(creator),
      name: opt(name),
      category: opt(category),
      source,
      discoveredBlock: blockNumber,
      // A factory-created collection cannot have transfers before its
      // creation block, so backfilling it from START_BLOCK only burns
      // RPC chunks. Registry/marketplace discoveries may pre-date their
      // discovery, so they keep the operator start block.
      startBlock: source === "factory" ? blockNumber : collectionStart,
      updateCreator: options.updateCreator,
      metadataUri: options.metadataUri ?? null,
      updateMetadata: options.updateMetadata,
    });
  };

  // Reorg-removed logs are only actionable for collection transfers, whose
  // ownership/balances can be rewound from the surviving transfer history.
  // Applying a removed storefront/marketplace/registry log as if it were
  // canonical would corrupt state, so skip it; CONFIRMATIONS is the guard
  // against indexing a log that is later removed (see README).
  const isCollectionTransfer =
    log.source === "collection" && ["Transfer", "TransferSingle", "TransferBatch"].includes(log.eventName);
  if (log.removed && !isCollectionTransfer) return;

  switch (log.eventName) {
    // ------------------------------------------------ PlucoStorefront
    case "RangeReserved": {
      await repo.upsertRange({
        rangeId: num(log, "rangeId"),
        voucherHash: s(log.args.voucherHash),
        creator: s(log.args.creator),
        buyer: opt(log.args.buyer),
        rangeStart: num(log, "rangeStart"),
        rangeEnd: num(log, "rangeEnd"),
        price: num(log, "price"),
        expiresAt: num(log, "expiresAt"),
        blockNumber,
        txHash: log.transactionHash,
      });
      return;
    }
    case "VoucherInvalidated": {
      await repo.invalidateVoucher(s(log.args.voucherHash));
      return;
    }
    case "Transfer": {
      if (log.source === "collection") {
        if (log.removed) {
          await repo.revertCollectionTransfer(log.transactionHash, logIndex);
          return;
        }
        await repo.recordCollectionTransfer({
          collection: s(log.address),
          tokenId: num(log, "tokenId"),
          from: s(log.args.from),
          to: s(log.args.to),
          blockNumber,
          txHash: log.transactionHash,
          logIndex,
        });
        return;
      }
      await repo.recordTransfer({
        tokenId: num(log, "tokenId"),
        from: s(log.args.from),
        to: s(log.args.to),
        blockNumber,
        txHash: log.transactionHash,
        logIndex,
      });
      return;
    }
    case "TransferSingle":
    case "TransferBatch": {
      // ERC-1155 movement on a watched collection contract. A removed log
      // reverts the whole log (every batch entry) at once.
      if (log.source !== "collection") return;
      if (log.removed) {
        await repo.revertCollection1155Transfer(log.transactionHash, logIndex);
        return;
      }
      const ids = log.eventName === "TransferSingle" ? [log.args.id] : log.args.ids;
      const values = log.eventName === "TransferSingle" ? [log.args.value] : log.args.values;
      if (!Array.isArray(ids) || !Array.isArray(values) || ids.length !== values.length) {
        throw new Error(
          `Malformed ${log.eventName} log ${log.transactionHash}:${logIndex}: ids/values length mismatch`,
        );
      }
      for (let batchIndex = 0; batchIndex < ids.length; batchIndex += 1) {
        if (!/^\d+$/.test(s(ids[batchIndex])) || !/^\d+$/.test(s(values[batchIndex]))) {
          throw new Error(`Malformed ${log.eventName} log ${log.transactionHash}:${logIndex}: id/value is not an unsigned integer`);
        }
        await repo.recordCollection1155Transfer({
          collection: s(log.address),
          operator: s(log.args.operator),
          tokenId: s(ids[batchIndex]),
          from: s(log.args.from),
          to: s(log.args.to),
          value: s(values[batchIndex]),
          blockNumber,
          txHash: log.transactionHash,
          logIndex,
          batchIndex,
        });
      }
      return;
    }
    case "Mint": {
      await repo.recordMint({
        tokenId: num(log, "tokenId"),
        buyer: s(log.args.buyer),
        creator: s(log.args.creator),
        price: num(log, "price"),
        fee: num(log, "fee"),
        blockNumber,
        txHash: log.transactionHash,
        logIndex,
      });
      return;
    }
    case "VoucherRedeemed": {
      await repo.recordSale({
        voucherHash: s(log.args.voucherHash),
        rangeId: num(log, "rangeId"),
        tokenId: num(log, "tokenId"),
        buyer: s(log.args.buyer),
        creator: opt(log.args.creator) ?? "0x0000000000000000000000000000000000000000",
        price: num(log, "price"),
        fee: num(log, "fee"),
        blockNumber,
        txHash: log.transactionHash,
        logIndex,
      });
      return;
    }

    // ------------------------------------------- PlucoRegistry / PlucoFactory
    case "CollectionRegistered": {
      // The log omits metadataURI; the poller's registry re-read fills it.
      await discover(log.args.collection, "registry", log.args.artist, log.args.name, log.args.category, {
        metadataUri: log.registryCollection?.metadataUri ?? null,
      });
      return;
    }
    case "CollectionCreated": {
      await discover(log.args.collection, "factory", log.args.creator, log.args.name, null);
      return;
    }
    case "CollectionStatusChanged": {
      await discover(log.args.collection, "registry", null, null, null);
      await repo.setCollectionActive(s(log.args.collection), log.args.active === true || log.args.active === "true");
      // Record verbatim like the other registry admin events, so the
      // activation history (tx/block) survives, not just the current flag.
      await repo.recordContractEvent({
        source: "registry",
        eventName: log.eventName,
        address: log.address ?? null,
        args: stringifyArgs(log.args),
        blockNumber,
        txHash: log.transactionHash,
        logIndex,
      });
      return;
    }
    case "CollectionMetadataUpdated": {
      // Emitted by setMetadataURI (new URI in the log) and by
      // setNameCategory (new name/category NOT in the log; the URI is the
      // unchanged one). Name/category/artist therefore come from the
      // poller's registry re-read when present; without it the stored
      // name/category are preserved and only the URI moves.
      const reread = log.registryCollection;
      await discover(
        log.args.collection,
        "registry",
        reread?.artist ?? null,
        reread?.name ?? null,
        reread?.category ?? null,
        {
          updateCreator: reread?.artist != null,
          metadataUri: opt(log.args.metadataURI) ?? reread?.metadataUri ?? null,
          updateMetadata: true,
        },
      );
      await repo.recordContractEvent({
        source: "registry",
        eventName: log.eventName,
        address: log.address ?? null,
        args: stringifyArgs(log.args),
        blockNumber,
        txHash: log.transactionHash,
        logIndex,
      });
      return;
    }
    case "CollectionNameCategoryUpdated": {
      // New name/category are in the log itself; no registry re-read
      // needed. metadataUri is untouched (null preserves the stored one).
      await discover(log.args.collection, "registry", null, log.args.name, log.args.category, {
        updateMetadata: true,
      });
      await repo.recordContractEvent({
        source: "registry",
        eventName: log.eventName,
        address: log.address ?? null,
        args: stringifyArgs(log.args),
        blockNumber,
        txHash: log.transactionHash,
        logIndex,
      });
      return;
    }
    case "CollectionArtistChanged": {
      // syncArtist (permissionless since core 9a7c378) emits this only when
      // the recorded artist actually changes; the event is unchanged.
      await discover(log.args.collection, "registry", log.args.newArtist ?? null, null, null, {
        updateCreator: true,
      });
      await repo.recordContractEvent({
        source: "registry",
        eventName: log.eventName,
        address: log.address ?? null,
        args: stringifyArgs(log.args),
        blockNumber,
        txHash: log.transactionHash,
        logIndex,
      });
      return;
    }

    // ------------------------------------------------ PlucoMarketplace
    case "Listed": {
      await discover(log.args.collection, "marketplace", null, null, null);
      await repo.upsertMarketListing({
        listingId: num(log, "listingId"),
        collection: s(log.args.collection),
        tokenId: num(log, "tokenId"),
        seller: s(log.args.seller),
        price: num(log, "price"),
        paymentToken: s(log.args.paymentToken),
        active: true,
        blockNumber,
        txHash: log.transactionHash,
        logIndex,
      });
      return;
    }
    case "PriceUpdated": {
      await repo.updateMarketListingPrice(
        num(log, "listingId"),
        num(log, "price"),
        s(log.args.paymentToken),
        blockNumber,
        log.transactionHash,
        logIndex,
      );
      return;
    }
    case "Delisted": {
      // Core 9a7c378 emits Delisted on EVERY listing close (cancel, buy,
      // acceptOffer closing a listing, relist superseding one), always
      // before the Sold/OfferAccepted/Listed log of the same transaction.
      // Closing is idempotent and (block, logIndex)-guarded in both
      // repositories, so Delisted-then-Sold, Sold-then-Delisted replay,
      // and duplicate Delisted all converge on one closed listing and
      // never create or double-count a sale (sales dedupe by tx/log).
      await repo.closeMarketListing(num(log, "listingId"), blockNumber, log.transactionHash, logIndex);
      return;
    }
    case "Sold": {
      const listingId = num(log, "listingId");
      await repo.recordMarketSale({
        kind: "sold",
        listingId,
        offerId: null,
        collection: null,
        tokenId: null,
        seller: null,
        buyer: s(log.args.buyer),
        price: num(log, "price"),
        royalty: num(log, "royalty"),
        fee: num(log, "fee"),
        paymentToken: s(log.args.paymentToken),
        blockNumber,
        txHash: log.transactionHash,
        logIndex,
      });
      await repo.closeMarketListing(listingId, blockNumber, log.transactionHash, logIndex);
      return;
    }
    case "OfferMade": {
      await discover(log.args.collection, "marketplace", null, null, null);
      await repo.upsertMarketOffer({
        offerId: num(log, "offerId"),
        collection: s(log.args.collection),
        tokenId: num(log, "tokenId"),
        bidder: s(log.args.bidder),
        amount: num(log, "amount"),
        paymentToken: s(log.args.paymentToken),
        expiresAt: num(log, "expiresAt"),
        status: "active",
        blockNumber,
        txHash: log.transactionHash,
        logIndex,
      });
      return;
    }
    case "OfferCancelled": {
      await repo.closeMarketOffer(num(log, "offerId"), "cancelled", blockNumber, log.transactionHash, logIndex);
      return;
    }
    case "OfferExpired": {
      await repo.closeMarketOffer(num(log, "offerId"), "expired", blockNumber, log.transactionHash, logIndex);
      return;
    }
    case "OfferAccepted": {
      const offerId = num(log, "offerId");
      await repo.recordMarketSale({
        kind: "offerAccepted",
        listingId: null,
        offerId,
        collection: null,
        tokenId: null,
        seller: s(log.args.seller),
        buyer: null,
        price: num(log, "amount"),
        royalty: num(log, "royalty"),
        fee: num(log, "fee"),
        paymentToken: s(log.args.paymentToken),
        blockNumber,
        txHash: log.transactionHash,
        logIndex,
      });
      await repo.closeMarketOffer(offerId, "accepted", blockNumber, log.transactionHash, logIndex);
      return;
    }

    default: {
      if (CONTRACT_EVENT_NAMES.has(log.eventName) || log.source !== undefined) {
        await repo.recordContractEvent({
          // Withdrawn/WithdrawnTo with a paymentToken can only be the marketplace;
          // without a source hint that is the safest attribution.
          source: log.source ?? (log.args.paymentToken !== undefined ? "marketplace" : "storefront"),
          eventName: log.eventName,
          address: log.address ?? null,
          args: stringifyArgs(log.args),
          blockNumber,
          txHash: log.transactionHash,
          logIndex,
        });
      }
      return;
    }
  }
}
