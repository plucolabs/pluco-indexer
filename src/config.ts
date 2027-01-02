import { isAddress } from "viem";
import type { IndexerConfig } from "./indexer.js";

export interface ServiceConfig extends IndexerConfig {
  databaseUrl: string;
  port: number;
  pollMs: number;
  /** Index to head once and exit (cron/scheduled-job hosts) instead of serving. */
  runOnce: boolean;
  /** Postgres pool size; keep small on free/serverless Postgres. */
  pgPoolMax: number;
  /** CORS origin for the public read API; "*" by default, null disables CORS. */
  corsOrigin: string | null;
  /** Per-IP read-API requests per minute (default 600; 0 disables). */
  apiRateLimitPerMinute: number;
}

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

/** Empty/whitespace env values (common in compose files) mean "unset". */
function envValue(env: Record<string, string | undefined>, name: string): string | undefined {
  const raw = env[name]?.trim();
  return raw ? raw : undefined;
}

function parseBigIntEnv(env: Record<string, string | undefined>, name: string, fallback: string, max?: bigint): bigint {
  const raw = envValue(env, name) ?? fallback;
  if (!/^\d+$/.test(raw)) throw new Error(`${name} must be a non-negative integer, got ${JSON.stringify(raw)}`);
  const value = BigInt(raw);
  if (max !== undefined && value > max) throw new Error(`${name} must be at most ${max}, got ${JSON.stringify(raw)}`);
  return value;
}

function parsePositiveIntEnv(env: Record<string, string | undefined>, name: string, fallback: string, max: number): number {
  const raw = envValue(env, name) ?? fallback;
  // Digits only: Number() would silently accept "1e3", "0x10" and "5.0".
  if (!/^\d+$/.test(raw)) throw new Error(`${name} must be a positive integer up to ${max}, got ${JSON.stringify(raw)}`);
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0 || value > max) {
    throw new Error(`${name} must be a positive integer up to ${max}, got ${JSON.stringify(raw)}`);
  }
  return value;
}

function parseNonNegativeIntEnv(env: Record<string, string | undefined>, name: string, fallback: string, max: number): number {
  const raw = envValue(env, name) ?? fallback;
  if (!/^\d+$/.test(raw)) throw new Error(`${name} must be a non-negative integer up to ${max}, got ${JSON.stringify(raw)}`);
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value > max) {
    throw new Error(`${name} must be a non-negative integer up to ${max}, got ${JSON.stringify(raw)}`);
  }
  return value;
}

function parseBooleanEnv(env: Record<string, string | undefined>, name: string): boolean {
  const raw = envValue(env, name);
  if (raw === undefined) return false;
  if (raw === "1" || raw.toLowerCase() === "true") return true;
  if (raw === "0" || raw.toLowerCase() === "false") return false;
  throw new Error(`${name} must be 1/true or 0/false, got ${JSON.stringify(raw)}`);
}

/** "*" (default), "none", or a single http(s) origin such as https://pluco.example. */
function parseCorsOriginEnv(env: Record<string, string | undefined>): string | null {
  const raw = envValue(env, "CORS_ORIGIN") ?? "*";
  if (raw === "*") return "*";
  if (raw.toLowerCase() === "none") return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`CORS_ORIGIN must be "*", "none" or an http(s) origin, got ${JSON.stringify(raw)}`);
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || url.pathname !== "/" || url.search || url.hash || url.username || url.password) {
    throw new Error(`CORS_ORIGIN must be "*", "none" or an http(s) origin, got ${JSON.stringify(raw)}`);
  }
  return url.origin;
}

function parseAddressEnv(
  env: Record<string, string | undefined>,
  name: string,
  required: boolean,
): `0x${string}` | undefined {
  const raw = envValue(env, name);
  if (!raw) {
    if (required) throw new Error(`${name} is required`);
    return undefined;
  }
  if (!isAddress(raw, { strict: false })) throw new Error(`${name} must be a 20-byte hex address, got ${JSON.stringify(raw)}`);
  if (raw.toLowerCase() === ZERO_ADDRESS) {
    throw new Error(`${name} must not be the zero address; set it to the deployed contract address`);
  }
  return raw as `0x${string}`;
}

/** Parse and validate service configuration from the environment. Throws naming the bad variable. */
export function parseConfig(env: Record<string, string | undefined> = process.env): ServiceConfig {
  const databaseUrl = envValue(env, "DATABASE_URL");
  if (!databaseUrl) throw new Error("DATABASE_URL is required");
  if (!/^postgres(ql)?:\/\//.test(databaseUrl)) {
    throw new Error("DATABASE_URL must be a postgres:// or postgresql:// connection string");
  }

  let database: URL;
  try {
    database = new URL(databaseUrl);
  } catch {
    throw new Error("DATABASE_URL must be a valid postgres:// URL with a host");
  }
  // pg silently defaults a hostless URL to localhost; fail loudly instead
  // of indexing into whatever Postgres happens to be local.
  if (!database.hostname) {
    throw new Error("DATABASE_URL must include a host, e.g. postgres://host:5432/dbname");
  }

  const rpcUrl = envValue(env, "BASE_RPC_URL") ?? "https://mainnet.base.org";
  let rpc: URL;
  try {
    rpc = new URL(rpcUrl);
  } catch {
    // Never echo the value: RPC URLs routinely carry an API key.
    throw new Error("BASE_RPC_URL must be an http(s) URL");
  }
  if (rpc.protocol !== "http:" && rpc.protocol !== "https:") {
    throw new Error("BASE_RPC_URL must be an http(s) URL");
  }

  const chunkSize = parseBigIntEnv(env, "CHUNK_SIZE", "2000", 1_000_000n);
  if (chunkSize <= 0n) throw new Error("CHUNK_SIZE must be greater than zero");

  const storefrontAddress = parseAddressEnv(env, "STOREFRONT_ADDRESS", true) as `0x${string}`;
  const marketplaceAddress = parseAddressEnv(env, "MARKETPLACE_ADDRESS", false);
  const registryAddress = parseAddressEnv(env, "REGISTRY_ADDRESS", false);
  const factoryAddress = parseAddressEnv(env, "FACTORY_ADDRESS", false);
  const attestationAddress = parseAddressEnv(env, "ATTESTATION_ADDRESS", false);

  const coreAddresses = new Map<string, string>();
  for (const [name, value] of [
    ["STOREFRONT_ADDRESS", storefrontAddress],
    ["MARKETPLACE_ADDRESS", marketplaceAddress],
    ["REGISTRY_ADDRESS", registryAddress],
    ["FACTORY_ADDRESS", factoryAddress],
    ["ATTESTATION_ADDRESS", attestationAddress],
  ] as const) {
    if (!value) continue;
    const previous = coreAddresses.get(value.toLowerCase());
    if (previous) throw new Error(`${name} must differ from ${previous}; each core contract has its own address`);
    coreAddresses.set(value.toLowerCase(), name);
  }

  const rawCollections = (envValue(env, "COLLECTION_ADDRESSES") ?? "").split(",").map((v) => v.trim()).filter(Boolean);
  if (rawCollections.length > 1000) {
    throw new Error(`COLLECTION_ADDRESSES must list at most 1000 addresses, got ${rawCollections.length}`);
  }
  const seenCollections = new Set<string>();
  const collectionAddresses: `0x${string}`[] = [];
  for (const a of rawCollections) {
    if (!isAddress(a, { strict: false })) {
      throw new Error(`COLLECTION_ADDRESSES must be comma-separated 20-byte hex addresses, got ${JSON.stringify(a)}`);
    }
    if (a.toLowerCase() === ZERO_ADDRESS) {
      throw new Error("COLLECTION_ADDRESSES must not contain the zero address");
    }
    const clash = coreAddresses.get(a.toLowerCase());
    if (clash) {
      throw new Error(`COLLECTION_ADDRESSES contains the ${clash} contract, which is indexed as that contract, not as a collection`);
    }
    if (seenCollections.has(a.toLowerCase())) continue;
    seenCollections.add(a.toLowerCase());
    collectionAddresses.push(a as `0x${string}`);
  }

  return {
    rpcUrl,
    storefrontAddress,
    marketplaceAddress,
    registryAddress,
    factoryAddress,
    attestationAddress,
    collectionAddresses,
    confirmations: parseBigIntEnv(env, "CONFIRMATIONS", "0", 1_000_000n),
    // Capped so a typo'd extra digit fails at startup instead of silently
    // indexing nothing forever (Base head is tens of millions).
    startBlock: parseBigIntEnv(env, "START_BLOCK", "0", 1_000_000_000n),
    chunkSize,
    databaseUrl,
    port: parsePositiveIntEnv(env, "PORT", "8787", 65535),
    // Cap below setTimeout's 2^31-1 overflow, which would fire immediately
    // and hammer the RPC in a busy loop.
    pollMs: parsePositiveIntEnv(env, "POLL_MS", "4000", 3_600_000),
    runOnce: parseBooleanEnv(env, "RUN_ONCE"),
    pgPoolMax: parsePositiveIntEnv(env, "PG_POOL_MAX", "10", 50),
    corsOrigin: parseCorsOriginEnv(env),
    apiRateLimitPerMinute: parseNonNegativeIntEnv(env, "API_RATE_LIMIT_PER_MIN", "600", 100_000),
  };
}
