import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createApi } from "../src/api.js";
import { parseConfig } from "../src/config.js";
import { InMemoryRepository } from "../src/repository.js";
import { formatError, pollDelayMs, withRetry } from "../src/retry.js";

const ENV = {
  DATABASE_URL: "postgres://pluco:pluco@localhost:5432/pluco",
  STOREFRONT_ADDRESS: "0x0000000000000000000000000000000000000001",
};

async function serve(options?: Parameters<typeof createApi>[1]) {
  const server = createApi(new InMemoryRepository(), options);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  return { server, base: `http://127.0.0.1:${address.port}` };
}

describe("free-host deploy configuration", () => {
  it("defaults to serve mode with a 10-connection pool and open CORS", () => {
    const config = parseConfig(ENV);
    expect(config.runOnce).toBe(false);
    expect(config.pgPoolMax).toBe(10);
    expect(config.corsOrigin).toBe("*");
  });

  it("parses RUN_ONCE, PG_POOL_MAX and a single CORS origin", () => {
    const config = parseConfig({ ...ENV, RUN_ONCE: "1", PG_POOL_MAX: "5", CORS_ORIGIN: "https://pluco.example/" });
    expect(config.runOnce).toBe(true);
    expect(config.pgPoolMax).toBe(5);
    expect(config.corsOrigin).toBe("https://pluco.example");
    expect(parseConfig({ ...ENV, RUN_ONCE: "false", CORS_ORIGIN: "none" }).corsOrigin).toBeNull();
  });

  it("rejects invalid deploy values naming the variable", () => {
    expect(() => parseConfig({ ...ENV, RUN_ONCE: "yes" })).toThrow(/RUN_ONCE/);
    expect(() => parseConfig({ ...ENV, PG_POOL_MAX: "0" })).toThrow(/PG_POOL_MAX/);
    expect(() => parseConfig({ ...ENV, PG_POOL_MAX: "51" })).toThrow(/PG_POOL_MAX/);
    expect(() => parseConfig({ ...ENV, CORS_ORIGIN: "https://pluco.example/path" })).toThrow(/CORS_ORIGIN/);
    expect(() => parseConfig({ ...ENV, CORS_ORIGIN: "ftp://pluco.example" })).toThrow(/CORS_ORIGIN/);
  });

  it("accepts a Neon-style DATABASE_URL with SSL parameters", () => {
    const config = parseConfig({
      ...ENV,
      DATABASE_URL: "postgresql://user:pass@ep-example.aws.neon.tech/pluco?sslmode=verify-full&channel_binding=require",
    });
    expect(config.databaseUrl).toContain("sslmode=verify-full");
  });
});

describe("read API CORS", () => {
  it("answers preflight and marks responses for browser callers", async () => {
    const { server, base } = await serve();
    try {
      const preflight = await fetch(`${base}/market/listings`, {
        method: "OPTIONS",
        headers: { origin: "https://pluco.example", "access-control-request-method": "GET" },
      });
      expect(preflight.status).toBe(204);
      expect(preflight.headers.get("access-control-allow-origin")).toBe("*");
      expect(preflight.headers.get("access-control-allow-methods")).toContain("GET");

      const health = await fetch(`${base}/health`, { headers: { origin: "https://pluco.example" } });
      expect(health.status).toBe(200);
      expect(health.headers.get("access-control-allow-origin")).toBe("*");
      expect(health.headers.get("x-content-type-options")).toBe("nosniff");

      const post = await fetch(`${base}/health`, { method: "POST" });
      expect(post.status).toBe(405);
      expect(post.headers.get("allow")).toContain("GET");
    } finally {
      server.close();
    }
  });

  it("omits CORS and rejects preflight when disabled", async () => {
    const { server, base } = await serve({ corsOrigin: null });
    try {
      const health = await fetch(`${base}/health`);
      expect(health.headers.get("access-control-allow-origin")).toBeNull();
      const preflight = await fetch(`${base}/health`, { method: "OPTIONS" });
      expect(preflight.status).toBe(405);
    } finally {
      server.close();
    }
  });
});

describe("withRetry", () => {
  it("retries transient failures and returns the eventual result", async () => {
    let calls = 0;
    const result = await withRetry(
      async () => {
        calls += 1;
        if (calls < 3) throw new Error("compute waking");
        return "ok";
      },
      { attempts: 5, delayMs: 1 },
    );
    expect(result).toBe("ok");
    expect(calls).toBe(3);
  });

  it("rethrows the last error after exhausting attempts", async () => {
    let calls = 0;
    await expect(
      withRetry(
        async () => {
          calls += 1;
          throw new Error(`failure ${calls}`);
        },
        { attempts: 3, delayMs: 1 },
      ),
    ).rejects.toThrow("failure 3");
    expect(calls).toBe(3);
  });
});

describe("poll backoff and log redaction", () => {
  it("never polls faster than POLL_MS while failing", () => {
    expect(pollDelayMs(4000, 0)).toBe(4000);
    expect(pollDelayMs(4000, 1)).toBe(8000);
    expect(pollDelayMs(4000, 10)).toBe(60_000);
    // Free-tier cadence: a 15-minute interval must not collapse to 60s
    // during an outage and keep serverless Postgres awake.
    expect(pollDelayMs(900_000, 1)).toBe(900_000);
    expect(pollDelayMs(900_000, 5)).toBe(900_000);
  });

  it("redacts connection URLs from error summaries", () => {
    const rpc = formatError(new Error("HTTP request failed. URL: https://base.example/v2/SECRETKEY Status: 429"));
    expect(rpc).toContain("https://base.example");
    expect(rpc).not.toContain("SECRETKEY");
    const db = formatError(new Error("connect postgres://user:dbpass@db.example:5432/pluco failed"));
    expect(db).toContain("postgres://db.example:5432");
    expect(db).not.toContain("dbpass");
    expect(formatError("plain failure")).toBe("plain failure");
  });

  it("withRetry validates attempts and delay", async () => {
    await expect(withRetry(async () => "x", { attempts: 0 })).rejects.toThrow(/attempts/);
    await expect(withRetry(async () => "x", { delayMs: 60_001 })).rejects.toThrow(/delayMs/);
  });

  it("docker compose passes RUN_ONCE through instead of silently serving", () => {
    const compose = readFileSync(new URL("../docker-compose.yml", import.meta.url), "utf8");
    expect(compose).toContain("RUN_ONCE: ${RUN_ONCE:-0}");
  });
});
