import type { Repository } from "./types.js";

export interface DecodedLog {
  eventName: string;
  args: Record<string, unknown>;
  blockNumber: bigint | null;
  transactionHash: string;
  logIndex: number | null;
}

const s = (v: unknown): string => String(v ?? "");
const opt = (v: unknown): string | null => (v === undefined || v === null ? null : String(v));

export async function applyLog(repo: Repository, log: DecodedLog): Promise<void> {
  const blockNumber = s(log.blockNumber ?? 0n);

  switch (log.eventName) {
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
      await repo.recordTransfer({
        tokenId: s(log.args.tokenId),
        from: s(log.args.from),
        to: s(log.args.to),
        blockNumber,
        txHash: log.transactionHash,
        logIndex: log.logIndex ?? 0,
      });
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
        logIndex: log.logIndex ?? 0,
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
        logIndex: log.logIndex ?? 0,
      });
      return;
    }
    default:
      return;
  }
}
