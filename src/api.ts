import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { PageOptions, Repository } from "./types.js";

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const MAX_LIMIT = 1000;

export interface ApiOptions {
  /** CORS origin for browser callers; "*" by default, null disables CORS. */
  corsOrigin?: string | null;
}

function corsHeaders(corsOrigin: string | null): Record<string, string> {
  if (corsOrigin === null) return {};
  return {
    "access-control-allow-origin": corsOrigin,
    ...(corsOrigin === "*" ? {} : { vary: "Origin" }),
  };
}

function sendJson(
  req: IncomingMessage,
  res: ServerResponse,
  status: number,
  body: unknown,
  corsOrigin: string | null = "*",
  extraHeaders: Record<string, string> = {},
): void {
  if (res.destroyed || res.writableEnded) return;
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    ...corsHeaders(corsOrigin),
    ...extraHeaders,
  });
  // HEAD mirrors GET headers without a body.
  res.end(req.method === "HEAD" ? undefined : payload);
}

/** Parse ?limit=&offset= with a bounded default so list responses stay finite. */
function parsePage(url: URL, defaultLimit: number): PageOptions | null {
  const limitRaw = url.searchParams.get("limit");
  const offsetRaw = url.searchParams.get("offset");
  const limit = limitRaw === null ? defaultLimit : /^\d+$/.test(limitRaw) ? Number(limitRaw) : NaN;
  const offset = offsetRaw === null ? 0 : /^\d+$/.test(offsetRaw) ? Number(offsetRaw) : NaN;
  if (!Number.isSafeInteger(limit) || limit <= 0 || limit > MAX_LIMIT) return null;
  if (!Number.isSafeInteger(offset) || offset < 0) return null;
  return { limit, offset };
}

export function createApi(repo: Repository, options: ApiOptions = {}) {
  const corsOrigin = options.corsOrigin === undefined ? "*" : options.corsOrigin;
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      // Browser preflight for the public read API (the pluco web app calls
      // this cross-origin); without it every browser fetch is blocked.
      if (req.method === "OPTIONS") {
        if (corsOrigin === null) {
          sendJson(req, res, 405, { error: "method not allowed" }, corsOrigin, { allow: "GET, HEAD" });
          return;
        }
        res.writeHead(204, {
          ...corsHeaders(corsOrigin),
          "access-control-allow-methods": "GET, HEAD, OPTIONS",
          "access-control-allow-headers": "content-type",
          "access-control-max-age": "86400",
          "content-length": "0",
        });
        res.end();
        return;
      }
      if (req.method !== "GET" && req.method !== "HEAD") {
        sendJson(req, res, 405, { error: "method not allowed" }, corsOrigin, { allow: "GET, HEAD, OPTIONS" });
        return;
      }
      const page = (defaultLimit = MAX_LIMIT): PageOptions | null => {
        const parsed = parsePage(url, defaultLimit);
        if (!parsed) sendJson(req, res, 400, { error: `limit must be 1-${MAX_LIMIT} and offset a non-negative integer` }, corsOrigin);
        return parsed;
      };
      // Canonical token id (no leading zeros) so every repository agrees.
      const tokenId = (raw: string) => BigInt(raw).toString();

      if (url.pathname === "/health") {
        // Includes the indexed cursor so a stalled indexer is visible, and
        // fails when the database is unreachable instead of claiming ok.
        const cursor = await repo.getCursor();
        sendJson(req, res, 200, { ok: true, lastIndexedBlock: cursor === null ? null : cursor.toString() }, corsOrigin);
        return;
      }
      const pieceMatch = url.pathname.match(/^\/pieces\/(\d+)$/);
      if (pieceMatch) {
        const piece = await repo.getPiece(tokenId(pieceMatch[1]));
        if (!piece) {
          sendJson(req, res, 404, { error: "piece not found" }, corsOrigin);
          return;
        }
        sendJson(req, res, 200, piece, corsOrigin);
        return;
      }
      if (url.pathname === "/sales") {
        const creator = url.searchParams.get("creator");
        if (!creator) {
          sendJson(req, res, 400, { error: "creator query parameter is required" }, corsOrigin);
          return;
        }
        if (!ADDRESS_RE.test(creator)) {
          sendJson(req, res, 400, { error: "invalid creator address" }, corsOrigin);
          return;
        }
        const parsed = page();
        if (parsed) sendJson(req, res, 200, await repo.getSalesByCreator(creator, parsed), corsOrigin);
        return;
      }
      if (url.pathname === "/collections") {
        const parsed = page();
        if (parsed) sendJson(req, res, 200, await repo.getCollections(parsed), corsOrigin);
        return;
      }
      const collectionTokensMatch = url.pathname.match(/^\/collections\/(0x[0-9a-fA-F]{40})\/tokens$/);
      if (collectionTokensMatch) {
        const parsed = page();
        if (parsed) sendJson(req, res, 200, await repo.getCollectionTokens(collectionTokensMatch[1], parsed), corsOrigin);
        return;
      }
      const collectionTokenMatch = url.pathname.match(/^\/collections\/(0x[0-9a-fA-F]{40})\/tokens\/(\d+)$/);
      if (collectionTokenMatch) {
        const token = await repo.getCollectionToken(collectionTokenMatch[1], tokenId(collectionTokenMatch[2]));
        if (!token) {
          sendJson(req, res, 404, { error: "collection token not found" }, corsOrigin);
          return;
        }
        sendJson(req, res, 200, token, corsOrigin);
        return;
      }
      const collectionBalancesMatch = url.pathname.match(/^\/collections\/(0x[0-9a-fA-F]{40})\/balances$/);
      if (collectionBalancesMatch) {
        const parsed = page();
        if (parsed) sendJson(req, res, 200, await repo.getCollection1155Balances(collectionBalancesMatch[1], undefined, parsed), corsOrigin);
        return;
      }
      const tokenBalancesMatch = url.pathname.match(/^\/collections\/(0x[0-9a-fA-F]{40})\/tokens\/(\d+)\/balances$/);
      if (tokenBalancesMatch) {
        const parsed = page();
        if (parsed) {
          sendJson(req, res, 200, await repo.getCollection1155Balances(tokenBalancesMatch[1], tokenId(tokenBalancesMatch[2]), parsed), corsOrigin);
        }
        return;
      }
      const ownerBalanceMatch = url.pathname.match(
        /^\/collections\/(0x[0-9a-fA-F]{40})\/tokens\/(\d+)\/balances\/(0x[0-9a-fA-F]{40})$/,
      );
      if (ownerBalanceMatch) {
        const balance = await repo.getCollection1155Balance(ownerBalanceMatch[1], tokenId(ownerBalanceMatch[2]), ownerBalanceMatch[3]);
        if (!balance) {
          sendJson(req, res, 404, { error: "collection balance not found" }, corsOrigin);
          return;
        }
        sendJson(req, res, 200, balance, corsOrigin);
        return;
      }
      if (url.pathname === "/market/listings") {
        const parsed = page();
        if (parsed) sendJson(req, res, 200, await repo.getMarketListings(parsed), corsOrigin);
        return;
      }
      if (url.pathname === "/market/offers") {
        const parsed = page();
        if (parsed) sendJson(req, res, 200, await repo.getMarketOffers(parsed), corsOrigin);
        return;
      }
      if (url.pathname === "/market/sales") {
        const parsed = page(100);
        if (parsed) sendJson(req, res, 200, await repo.getMarketSales(parsed), corsOrigin);
        return;
      }
      if (url.pathname === "/listings") {
        const parsed = page();
        if (parsed) sendJson(req, res, 200, await repo.getListings({ ...parsed, excludeInvalidated: true }), corsOrigin);
        return;
      }
      sendJson(req, res, 404, { error: "not found" }, corsOrigin);
    } catch (error) {
      // Log detail server-side; never leak database/RPC error text to clients.
      console.error("api request failed", error);
      sendJson(req, res, 500, { error: "internal error" }, corsOrigin);
    }
  });
  server.headersTimeout = 10_000;
  server.requestTimeout = 30_000;
  server.keepAliveTimeout = 5_000;
  return server;
}
