import { isAddress } from "viem";
import type { IndexerConfig } from "./indexer.js";

export interface ServiceConfig extends IndexerConfig {
  databaseUrl: string;
  port: number;
  pollMs: number;
}

function parseBigIntEnv(env: Record<string, string | undefined>, name: string, fallback: string): bigint {
  const raw = env[name] ?? fallback;
  if (!/^\d+$/.test(raw.trim())) throw new Error(`${name} must be a non-negative integer, got ${JSON.stringify(raw)}`);
  return BigInt(raw.trim());
}

function parsePositiveIntEnv(env: Record<string, string | undefined>, name: string, fallback: string, max?: number): number {
  const raw = env[name] ?? fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0 || (max !== undefined && value > max)) {
    throw new Error(`${name} must be a positive integer${max ? ` up to ${max}` : ""}, got ${JSON.stringify(raw)}`);
  }
  return value;
}

function parseAddressEnv(
  env: Record<string, string | undefined>,
  name: string,
  required: boolean,
): `0x${string}` | undefined {
  const raw = env[name]?.trim();
  if (!raw) {
    if (required) throw new Error(`${name} is required`);
    return undefined;
  }
  if (!isAddress(raw, { strict: false })) throw new Error(`${name} must be a 20-byte hex address, got ${JSON.stringify(raw)}`);
  return raw as `0x${string}`;
}

/** Parse and validate service configuration from the environment. Throws naming the bad variable. */
export function parseConfig(env: Record<string, string | undefined> = process.env): ServiceConfig {
  const databaseUrl = env.DATABASE_URL?.trim();
  if (!databaseUrl) throw new Error("DATABASE_URL is required");

  const chunkSize = parseBigIntEnv(env, "CHUNK_SIZE", "2000");
  if (chunkSize <= 0n) throw new Error("CHUNK_SIZE must be greater than zero");

  const collectionAddresses = (env.COLLECTION_ADDRESSES ?? "")
    .split(",")
    .map((a) => a.trim())
    .filter(Boolean)
    .map((a) => {
      if (!isAddress(a, { strict: false })) {
        throw new Error(`COLLECTION_ADDRESSES must be comma-separated 20-byte hex addresses, got ${JSON.stringify(a)}`);
      }
      return a as `0x${string}`;
    });

  return {
    rpcUrl: env.BASE_RPC_URL?.trim() || "https://mainnet.base.org",
    storefrontAddress: parseAddressEnv(env, "STOREFRONT_ADDRESS", true) as `0x${string}`,
    marketplaceAddress: parseAddressEnv(env, "MARKETPLACE_ADDRESS", false),
    registryAddress: parseAddressEnv(env, "REGISTRY_ADDRESS", false),
    factoryAddress: parseAddressEnv(env, "FACTORY_ADDRESS", false),
    collectionAddresses,
    confirmations: parseBigIntEnv(env, "CONFIRMATIONS", "0"),
    startBlock: parseBigIntEnv(env, "START_BLOCK", "0"),
    chunkSize,
    databaseUrl,
    port: parsePositiveIntEnv(env, "PORT", "8787", 65535),
    pollMs: parsePositiveIntEnv(env, "POLL_MS", "4000"),
  };
}
