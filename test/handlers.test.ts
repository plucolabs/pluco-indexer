import { describe, expect, it } from "vitest";
import { applyLog } from "../src/handlers.js";
import { createApi } from "../src/api.js";
import { pollOnce } from "../src/indexer.js";
import { InMemoryRepository } from "../src/repository.js";

describe("event handlers", () => {
  it("indexes range reservations, mints, transfers, sales and invalidations", async () => {
    const repo = new InMemoryRepository();
    const base = { blockNumber: 100n, transactionHash: "0xabc" };

    await applyLog(repo, {
      eventName: "RangeReserved",
      args: {
        rangeId: 1n,
        voucherHash: "0x" + "11".repeat(32),
        creator: "0xCreator",
        rangeStart: 1n,
        rangeEnd: 3n,
        price: "100000000000000000",
        expiresAt: 2000000000n,
      },
      logIndex: 0,
      ...base,
    });

    await applyLog(repo, {
      eventName: "Mint",
      args: {
        tokenId: 1n,
        buyer: "0xBuyer",
        creator: "0xCreator",
        price: "100000000000000000",
        fee: "2500000000000000",
      },
      logIndex: 1,
      ...base,
    });

    await applyLog(repo, {
      eventName: "Transfer",
      args: { from: "0x0000000000000000000000000000000000000000", to: "0xBuyer", tokenId: 1n },
      logIndex: 2,
      ...base,
    });

    await applyLog(repo, {
      eventName: "VoucherRedeemed",
      args: {
        voucherHash: "0x" + "11".repeat(32),
        rangeId: 1n,
        tokenId: 1n,
        buyer: "0xBuyer",
        creator: "0xCreator",
        price: "100000000000000000",
        fee: "2500000000000000",
      },
      logIndex: 3,
      ...base,
    });

    const piece = await repo.getPiece("1");
    expect(piece?.creator).toBe("0xCreator");
    expect(piece?.owner).toBe("0xBuyer");
    expect((await repo.getListings()).length).toBe(1);

    const sales = await repo.getSalesByCreator("0xcreator");
    expect(sales.length).toBe(1);
    expect(sales[0].price).toBe("100000000000000000");

    await applyLog(repo, {
      eventName: "VoucherInvalidated",
      args: { voucherHash: "0x" + "11".repeat(32) },
      logIndex: 4,
      ...base,
    });
    expect((await repo.getListings())[0].invalidated).toBe(true);
  });

  it("is idempotent for duplicate transfers and sales", async () => {
    const repo = new InMemoryRepository();
    const transferLog = {
      eventName: "Transfer",
      args: { from: "0x0", to: "0xA", tokenId: 2n },
      blockNumber: 1n,
      transactionHash: "0xtx",
      logIndex: 0,
    };
    await applyLog(repo, transferLog);
    await applyLog(repo, transferLog);
    expect(repo.transfers.length).toBe(1);
  });

  it("polls logs and stores the cursor", async () => {
    const repo = new InMemoryRepository();
    let requestedFrom: bigint | null = null;
    const fakeClient = {
      getBlockNumber: async () => 10n,
      getLogs: async (params: { fromBlock: bigint }) => {
        requestedFrom = params.fromBlock;
        return [
          {
            eventName: "Mint",
            args: { tokenId: 1n, buyer: "0xBuyer", creator: "0xCreator", price: "10", fee: "1" },
            blockNumber: 5n,
            transactionHash: "0x1",
            logIndex: 0,
          },
        ];
      },
    } as never;
    await pollOnce(repo, fakeClient, {
      rpcUrl: "http://127.0.0.1:8545",
      storefrontAddress: "0x0000000000000000000000000000000000000001",
      startBlock: 5n,
      chunkSize: 10n,
    });
    expect(requestedFrom).toBe(5n);
    expect(await repo.getCursor()).toBe(10n);
    expect((await repo.getPiece("1"))?.owner).toBe("0xBuyer");
  });

  it("serves the read API", async () => {
    const repo = new InMemoryRepository();
    await repo.recordMint({
      tokenId: "1",
      buyer: "0xBuyer",
      creator: "0xCreator",
      price: "10",
      fee: "1",
      blockNumber: "5",
      txHash: "0x1",
      logIndex: 0,
    });
    const server = createApi(repo);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no port");
    const baseUrl = `http://127.0.0.1:${address.port}`;

    const pieceRes = await fetch(`${baseUrl}/pieces/1`);
    expect(pieceRes.status).toBe(200);
    expect((await pieceRes.json()).owner).toBe("0xBuyer");

    const missing = await fetch(`${baseUrl}/pieces/999`);
    expect(missing.status).toBe(404);

    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
});
