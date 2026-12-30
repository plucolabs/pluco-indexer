import type { Repository } from "./types.js";

export interface DecodedLog {
  eventName: string;
  args: Record<string, unknown>;
  blockNumber: bigint | null;
  transactionHash: string;
  logIndex: number | null;
  /** Which unified contract emitted the log; set by the poller. */
  source?: "storefront" | "marketplace" | "registry" | "factory" | "collection";
  /** True when the RPC reports the log as removed by a reorg. */
  removed?: boolean;
  /** Operator start block; newly discovered collections scan transfers from here. */
  startBlock?: bigint;
  /** Emitting contract address, when known. */
  address?: string;
}

/**
 * Admin/auxiliary events recorded verbatim in `contract_events` with their
 * source, since several names (Withdrawn, FeeSet, TreasurySet,
 * OwnershipTransferred) exist on both PlucoStorefront and PlucoMarketplace
 * with different argument shapes.
 */
export const CONTRACT_EVENT_NAMES = new Set([
  "Withdrawn",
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
  "RegistrarSet",
]);

const s = (v: unknown): string => String(v ?? "");
const opt = (v: unknown): string | null => (v === undefined || v === null ? null : String(v));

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
  ): Promise<void> => {
    const addr = s(address);
    if (!/^0x[0-9a-fA-F]{40}$/.test(addr)) return;
    await repo.ensureCollection({
      address: addr,
      creator: opt(creator),
      name: opt(name),
      category: opt(category),
      source,
      discoveredBlock: blockNumber,
      startBlock: collectionStart,
    });
  };

  switch (log.eventName) {
    // ------------------------------------------------ PlucoStorefront
    case "RangeReserved": {
      await repo.upsertRange({
        rangeId: s(log.args.rangeId),
        voucherHash: s(log.args.voucherHash),
        creator: s(log.args.creator),
        buyer: null,
        rangeStart: s(log.args.rangeStart),
        rangeEnd: s(log.args.rangeEnd),
        price: s(log.args.price),
        expiresAt: s(log.args.expiresAt),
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
          tokenId: s(log.args.tokenId),
          from: s(log.args.from),
          to: s(log.args.to),
          blockNumber,
          txHash: log.transactionHash,
          logIndex,
        });
        return;
      }
      await repo.recordTransfer({
        tokenId: s(log.args.tokenId),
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
        tokenId: s(log.args.tokenId),
        buyer: s(log.args.buyer),
        creator: s(log.args.creator),
        price: s(log.args.price),
        fee: s(log.args.fee),
        blockNumber,
        txHash: log.transactionHash,
        logIndex,
      });
      return;
    }
    case "VoucherRedeemed": {
      await repo.recordSale({
        voucherHash: s(log.args.voucherHash),
        rangeId: s(log.args.rangeId),
        tokenId: s(log.args.tokenId),
        buyer: s(log.args.buyer),
        creator: opt(log.args.creator) ?? "0x0000000000000000000000000000000000000000",
        price: s(log.args.price),
        fee: s(log.args.fee),
        blockNumber,
        txHash: log.transactionHash,
        logIndex,
      });
      return;
    }

    // ------------------------------------------- PlucoRegistry / PlucoFactory
    case "CollectionRegistered": {
      await discover(log.args.collection, "registry", log.args.artist, log.args.name, log.args.category);
      return;
    }
    case "CollectionCreated": {
      await discover(log.args.collection, "factory", log.args.creator, log.args.name, null);
      return;
    }
    case "CollectionStatusChanged": {
      await discover(log.args.collection, "registry", null, null, null);
      await repo.setCollectionActive(s(log.args.collection), log.args.active === true || log.args.active === "true");
      return;
    }
    case "CollectionMetadataUpdated":
    case "CollectionArtistChanged": {
      await discover(log.args.collection, "registry", log.args.newArtist ?? null, null, null);
      const args: Record<string, string> = {};
      for (const [key, value] of Object.entries(log.args)) args[key] = s(value);
      await repo.recordContractEvent({
        source: "registry",
        eventName: log.eventName,
        address: log.address ?? null,
        args,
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
        listingId: s(log.args.listingId),
        collection: s(log.args.collection),
        tokenId: s(log.args.tokenId),
        seller: s(log.args.seller),
        price: s(log.args.price),
        paymentToken: s(log.args.paymentToken),
        active: true,
        blockNumber,
        txHash: log.transactionHash,
      });
      return;
    }
    case "PriceUpdated": {
      await repo.updateMarketListingPrice(
        s(log.args.listingId),
        s(log.args.price),
        s(log.args.paymentToken),
        blockNumber,
        log.transactionHash,
      );
      return;
    }
    case "Delisted": {
      await repo.closeMarketListing(s(log.args.listingId), blockNumber, log.transactionHash);
      return;
    }
    case "Sold": {
      const listingId = s(log.args.listingId);
      await repo.recordMarketSale({
        kind: "sold",
        listingId,
        offerId: null,
        collection: null,
        tokenId: null,
        seller: null,
        buyer: s(log.args.buyer),
        price: s(log.args.price),
        royalty: s(log.args.royalty),
        fee: s(log.args.fee),
        paymentToken: s(log.args.paymentToken),
        blockNumber,
        txHash: log.transactionHash,
        logIndex,
      });
      await repo.closeMarketListing(listingId, blockNumber, log.transactionHash);
      return;
    }
    case "OfferMade": {
      await discover(log.args.collection, "marketplace", null, null, null);
      await repo.upsertMarketOffer({
        offerId: s(log.args.offerId),
        collection: s(log.args.collection),
        tokenId: s(log.args.tokenId),
        bidder: s(log.args.bidder),
        amount: s(log.args.amount),
        paymentToken: s(log.args.paymentToken),
        expiresAt: s(log.args.expiresAt),
        status: "active",
        blockNumber,
        txHash: log.transactionHash,
      });
      return;
    }
    case "OfferCancelled": {
      await repo.closeMarketOffer(s(log.args.offerId), "cancelled", blockNumber, log.transactionHash);
      return;
    }
    case "OfferExpired": {
      await repo.closeMarketOffer(s(log.args.offerId), "expired", blockNumber, log.transactionHash);
      return;
    }
    case "OfferAccepted": {
      const offerId = s(log.args.offerId);
      await repo.recordMarketSale({
        kind: "offerAccepted",
        listingId: null,
        offerId,
        collection: null,
        tokenId: null,
        seller: s(log.args.seller),
        buyer: null,
        price: s(log.args.amount),
        royalty: s(log.args.royalty),
        fee: s(log.args.fee),
        paymentToken: s(log.args.paymentToken),
        blockNumber,
        txHash: log.transactionHash,
        logIndex,
      });
      await repo.closeMarketOffer(offerId, "accepted", blockNumber, log.transactionHash);
      return;
    }

    default: {
      if (CONTRACT_EVENT_NAMES.has(log.eventName) || log.source !== undefined) {
        const args: Record<string, string> = {};
        for (const [key, value] of Object.entries(log.args)) args[key] = s(value);
        await repo.recordContractEvent({
          // Withdrawn with a paymentToken can only be the marketplace;
          // without a source hint that is the safest attribution.
          source: log.source ?? (log.args.paymentToken !== undefined ? "marketplace" : "storefront"),
          eventName: log.eventName,
          address: log.address ?? null,
          args,
          blockNumber,
          txHash: log.transactionHash,
          logIndex,
        });
      }
      return;
    }
  }
}
