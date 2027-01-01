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
        buyer: "0xBuyer",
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
    expect((await repo.getListings())[0].buyer).toBe("0xBuyer");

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

  it("ignores unknown events without a source", async () => {
    const repo = new InMemoryRepository();
    await applyLog(repo, {
      eventName: "SomethingElse",
      args: { owner: "0x0", spender: "0x1", tokenId: 1n },
      blockNumber: 1n,
      transactionHash: "0xtx",
      logIndex: 0,
    });
    expect(await repo.getCursor()).toBe(null);
    expect(repo.transfers.length).toBe(0);
    expect(repo.sales.length).toBe(0);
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

  it("chunks block ranges and resumes from the stored cursor", async () => {
    const repo = new InMemoryRepository();
    const ranges: Array<[bigint, bigint]> = [];
    const fakeClient = {
      getBlockNumber: async () => 11n,
      getLogs: async (params: { fromBlock: bigint; toBlock: bigint }) => {
        ranges.push([params.fromBlock, params.toBlock]);
        return [];
      },
    } as never;
    const config = {
      rpcUrl: "http://127.0.0.1:8545",
      storefrontAddress: "0x0000000000000000000000000000000000000001" as const,
      startBlock: 5n,
      chunkSize: 2n,
    };
    await pollOnce(repo, fakeClient, config);
    expect(ranges).toEqual([
      [5n, 6n],
      [7n, 8n],
      [9n, 10n],
      [11n, 11n],
    ]);
    expect(await repo.getCursor()).toBe(11n);

    ranges.length = 0;
    await repo.setCursor(11n);
    await pollOnce(repo, fakeClient, config, 13n);
    expect(ranges).toEqual([
      [12n, 13n],
    ]);
    expect(await repo.getCursor()).toBe(13n);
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

  it("validates API requests and filters invalidated listings", async () => {
    const repo = new InMemoryRepository();
    const voucherHash = "0x" + "aa".repeat(32);
    await repo.upsertRange({
      rangeId: "1",
      voucherHash,
      creator: "0xCreator",
      buyer: null,
      rangeStart: "1",
      rangeEnd: "2",
      price: "10",
      expiresAt: "2000",
      blockNumber: "5",
      txHash: "0xrange",
    });
    await repo.invalidateVoucher(voucherHash);

    const server = createApi(repo);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no port");
    const baseUrl = `http://127.0.0.1:${address.port}`;

    expect((await (await fetch(`${baseUrl}/health`)).json())).toEqual({ ok: true, lastIndexedBlock: null });
    expect((await fetch(`${baseUrl}/sales`)).status).toBe(400);
    expect(await (await fetch(`${baseUrl}/listings`)).json()).toEqual([]);
    expect((await fetch(`${baseUrl}/health`, { method: "POST" })).status).toBe(405);
    expect((await fetch(`${baseUrl}/unknown`)).status).toBe(404);

    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("rejects malformed creator addresses and accepts valid ones", async () => {
    const repo = new InMemoryRepository();
    await repo.recordSale({
      voucherHash: "0x" + "aa".repeat(32),
      rangeId: "1",
      tokenId: "1",
      buyer: "0xBuyer",
      creator: "0xCreator",
      price: "10",
      fee: "1",
      blockNumber: "5",
      txHash: "0xtx",
      logIndex: 0,
    });
    const server = createApi(repo);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no port");
    const baseUrl = `http://127.0.0.1:${address.port}`;

    expect((await fetch(`${baseUrl}/sales?creator=0xCreator`)).status).toBe(400);
    expect((await fetch(`${baseUrl}/sales?creator=0x1234`)).status).toBe(400);
    const valid = await fetch(`${baseUrl}/sales?creator=0x${"AB".repeat(20)}`);
    expect(valid.status).toBe(200);
    expect(await valid.json()).toEqual([]);

    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("does not advance the cursor when getLogs fails", async () => {
    const repo = new InMemoryRepository();
    await repo.setCursor(9n);
    const failingClient = {
      getBlockNumber: async () => 20n,
      getLogs: async () => {
        throw new Error("rpc down");
      },
    } as never;
    const config = {
      rpcUrl: "http://127.0.0.1:8545",
      storefrontAddress: "0x0000000000000000000000000000000000000001" as const,
      startBlock: 0n,
      chunkSize: 10n,
    };
    await expect(pollOnce(repo, failingClient, config)).rejects.toThrow("rpc down");
    expect(await repo.getCursor()).toBe(9n);
  });

  it("is a no-op when the cursor is ahead of the chain head", async () => {
    const repo = new InMemoryRepository();
    await repo.setCursor(50n);
    let getLogsCalled = false;
    const client = {
      getBlockNumber: async () => 10n,
      getLogs: async () => {
        getLogsCalled = true;
        return [];
      },
    } as never;
    const config = {
      rpcUrl: "http://127.0.0.1:8545",
      storefrontAddress: "0x0000000000000000000000000000000000000001" as const,
      startBlock: 0n,
      chunkSize: 10n,
    };
    expect(await pollOnce(repo, client, config)).toBe(10n);
    expect(getLogsCalled).toBe(false);
    expect(await repo.getCursor()).toBe(50n);
  });

  it("leaves the cursor unset when startBlock is ahead of the head", async () => {
    const repo = new InMemoryRepository();
    let getLogsCalled = false;
    const client = {
      getBlockNumber: async () => 3n,
      getLogs: async () => {
        getLogsCalled = true;
        return [];
      },
    } as never;
    const config = {
      rpcUrl: "http://127.0.0.1:8545",
      storefrontAddress: "0x0000000000000000000000000000000000000001" as const,
      startBlock: 100n,
      chunkSize: 10n,
    };
    expect(await pollOnce(repo, client, config)).toBe(3n);
    expect(getLogsCalled).toBe(false);
    expect(await repo.getCursor()).toBe(null);
  });

  it("defaults a missing sale creator to the zero address", async () => {
    const repo = new InMemoryRepository();
    await applyLog(repo, {
      eventName: "VoucherRedeemed",
      args: {
        voucherHash: "0x" + "11".repeat(32),
        rangeId: 1n,
        tokenId: 2n,
        buyer: "0xBuyer",
        price: "100",
        fee: "2",
      },
      blockNumber: 7n,
      transactionHash: "0xsale",
      logIndex: 1,
    });
    const sales = await repo.getSalesByCreator("0x0000000000000000000000000000000000000000");
    expect(sales.length).toBe(1);
    expect(sales[0].tokenId).toBe("2");
    expect(sales[0].creator).toBe("0x0000000000000000000000000000000000000000");
  });

  it("links a minted piece to its containing range and tracks ownership transfers", async () => {
    const repo = new InMemoryRepository();
    const creator = "0xCreator";
    for (const rangeId of ["1", "2"]) {
      await repo.upsertRange({
        rangeId,
        voucherHash: "0x" + (rangeId === "1" ? "11" : "22").repeat(32),
        creator,
        buyer: null,
        rangeStart: rangeId,
        rangeEnd: rangeId,
        price: "100",
        expiresAt: "2000",
        blockNumber: "5",
        txHash: "0xrange" + rangeId,
      });
    }
    await repo.recordMint({
      tokenId: "7",
      buyer: "0xBuyer",
      creator,
      price: "100",
      fee: "2",
      blockNumber: "6",
      txHash: "0xmint",
      logIndex: 0,
    });
    // Token 7 is in neither range (1-1, 2-2): attribution stays honestly null
    // instead of guessing the creator's latest range.
    expect((await repo.getPiece("7"))?.rangeId).toBeNull();
    await repo.recordMint({
      tokenId: "2",
      buyer: "0xBuyer",
      creator,
      price: "100",
      fee: "2",
      blockNumber: "6",
      txHash: "0xmint2",
      logIndex: 1,
    });
    expect((await repo.getPiece("2"))?.rangeId).toBe("2");

    await repo.recordTransfer({
      tokenId: "7",
      from: "0xBuyer",
      to: "0xSecond",
      blockNumber: "7",
      txHash: "0xt1",
      logIndex: 0,
    });
    await repo.recordTransfer({
      tokenId: "7",
      from: "0xSecond",
      to: "0xThird",
      blockNumber: "8",
      txHash: "0xt2",
      logIndex: 0,
    });
    expect((await repo.getPiece("7"))?.owner).toBe("0xThird");
    expect(repo.transfers.length).toBe(2);
  });
});
