import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";
import { PgRepository } from "../src/repository.js";

const databaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!databaseUrl)("PgRepository", () => {
  let pool: Pool;
  let repo: PgRepository;

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl });
    repo = new PgRepository(pool);
    await repo.migrate();
    await pool.query("TRUNCATE ranges, pieces, transfers, sales, sync_state RESTART IDENTITY");
  });

  afterAll(async () => {
    await pool?.query("TRUNCATE ranges, pieces, transfers, sales, sync_state RESTART IDENTITY");
    await pool?.end();
  });

  it("persists ranges, pieces and sales", async () => {
    await repo.upsertRange({
      rangeId: "1",
      voucherHash: "0x" + "aa".repeat(32),
      creator: "0xcreator",
      buyer: null,
      rangeStart: "1",
      rangeEnd: "2",
      price: "100",
      expiresAt: "2000",
      blockNumber: "10",
      txHash: "0xrange",
    });
    await repo.recordMint({
      tokenId: "1",
      buyer: "0xbuyer",
      creator: "0xcreator",
      price: "100",
      fee: "2",
      blockNumber: "11",
      txHash: "0xmint",
      logIndex: 0,
    });
    await repo.recordSale({
      voucherHash: "0x" + "aa".repeat(32),
      rangeId: "1",
      tokenId: "1",
      buyer: "0xbuyer",
      creator: "0xcreator",
      price: "100",
      fee: "2",
      blockNumber: "11",
      txHash: "0xmint",
      logIndex: 0,
    });
    await repo.setCursor(11n);

    expect(await repo.getCursor()).toBe(11n);
    expect((await repo.getPiece("1"))?.creator).toBe("0xcreator");
    expect((await repo.getSalesByCreator("0xCREATOR")).length).toBe(1);
    expect((await repo.getListings()).length).toBe(1);
  });
});
