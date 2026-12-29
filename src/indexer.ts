import { createPublicClient, http, parseAbiItem } from "viem";
import { base } from "viem/chains";
import { applyLog } from "./handlers.js";
import type { Repository } from "./types.js";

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

export const STOREFRONT_EVENTS = [RANGE_RESERVED, VOUCHER_INVALIDATED, TRANSFER, MINT, VOUCHER_REDEEMED] as const;

export interface IndexerConfig {
  rpcUrl: string;
  storefrontAddress: `0x${string}`;
  startBlock: bigint;
  chunkSize: bigint;
}

export function createPublicBaseClient(rpcUrl: string) {
  return createPublicClient({ chain: base, transport: http(rpcUrl) });
}

export type IndexerClient = ReturnType<typeof createPublicBaseClient>;

export async function pollOnce(
  repo: Repository,
  client: IndexerClient,
  config: IndexerConfig,
  latestBlock?: bigint,
): Promise<bigint> {
  const head = latestBlock ?? (await client.getBlockNumber());
  const cursor = await repo.getCursor();
  let from = cursor === null ? config.startBlock : cursor + 1n;
  if (from > head) return head;

  while (from <= head) {
    const to = from + config.chunkSize - 1n > head ? head : from + config.chunkSize - 1n;
    const logs = await client.getLogs({
      address: config.storefrontAddress,
      events: STOREFRONT_EVENTS,
      fromBlock: from,
      toBlock: to,
    });

    for (const log of logs) {
      if (!log.eventName) continue;
      await applyLog(repo, {
        eventName: log.eventName,
        args: (log.args ?? {}) as Record<string, unknown>,
        blockNumber: log.blockNumber,
        transactionHash: log.transactionHash ?? "",
        logIndex: log.logIndex ?? null,
      });
    }

    await repo.setCursor(to);
    from = to + 1n;
  }

  return head;
}
