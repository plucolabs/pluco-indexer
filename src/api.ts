import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { Repository } from "./types.js";

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(payload);
}

export function createApi(repo: Repository) {
  return createServer(async (req: IncomingMessage, res: ServerResponse) => {
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      if (req.method !== "GET") {
        sendJson(res, 405, { error: "method not allowed" });
        return;
      }
      if (url.pathname === "/health") {
        sendJson(res, 200, { ok: true });
        return;
      }
      const pieceMatch = url.pathname.match(/^\/pieces\/(\d+)$/);
      if (pieceMatch) {
        const piece = await repo.getPiece(pieceMatch[1]);
        if (!piece) {
          sendJson(res, 404, { error: "piece not found" });
          return;
        }
        sendJson(res, 200, piece);
        return;
      }
      if (url.pathname === "/sales") {
        const creator = url.searchParams.get("creator");
        if (!creator) {
          sendJson(res, 400, { error: "creator query parameter is required" });
          return;
        }
        if (!ADDRESS_RE.test(creator)) {
          sendJson(res, 400, { error: "invalid creator address" });
          return;
        }
        sendJson(res, 200, await repo.getSalesByCreator(creator));
        return;
      }
      if (url.pathname === "/collections") {
        sendJson(res, 200, await repo.getCollections());
        return;
      }
      const collectionTokensMatch = url.pathname.match(/^\/collections\/(0x[0-9a-fA-F]{40})\/tokens$/);
      if (collectionTokensMatch) {
        sendJson(res, 200, await repo.getCollectionTokens(collectionTokensMatch[1]));
        return;
      }
      const collectionTokenMatch = url.pathname.match(/^\/collections\/(0x[0-9a-fA-F]{40})\/tokens\/(\d+)$/);
      if (collectionTokenMatch) {
        const token = await repo.getCollectionToken(collectionTokenMatch[1], collectionTokenMatch[2]);
        if (!token) {
          sendJson(res, 404, { error: "collection token not found" });
          return;
        }
        sendJson(res, 200, token);
        return;
      }
      const collectionBalancesMatch = url.pathname.match(/^\/collections\/(0x[0-9a-fA-F]{40})\/balances$/);
      if (collectionBalancesMatch) {
        sendJson(res, 200, await repo.getCollection1155Balances(collectionBalancesMatch[1]));
        return;
      }
      const tokenBalancesMatch = url.pathname.match(/^\/collections\/(0x[0-9a-fA-F]{40})\/tokens\/(\d+)\/balances$/);
      if (tokenBalancesMatch) {
        sendJson(res, 200, await repo.getCollection1155Balances(tokenBalancesMatch[1], tokenBalancesMatch[2]));
        return;
      }
      const ownerBalanceMatch = url.pathname.match(
        /^\/collections\/(0x[0-9a-fA-F]{40})\/tokens\/(\d+)\/balances\/(0x[0-9a-fA-F]{40})$/,
      );
      if (ownerBalanceMatch) {
        const balance = await repo.getCollection1155Balance(ownerBalanceMatch[1], ownerBalanceMatch[2], ownerBalanceMatch[3]);
        if (!balance) {
          sendJson(res, 404, { error: "collection balance not found" });
          return;
        }
        sendJson(res, 200, balance);
        return;
      }
      if (url.pathname === "/market/listings") {
        sendJson(res, 200, await repo.getMarketListings());
        return;
      }
      if (url.pathname === "/market/offers") {
        sendJson(res, 200, await repo.getMarketOffers());
        return;
      }
      if (url.pathname === "/market/sales") {
        sendJson(res, 200, await repo.getMarketSales());
        return;
      }
      if (url.pathname === "/listings") {
        const listings = await repo.getListings();
        sendJson(
          res,
          200,
          listings.filter((l) => !l.invalidated),
        );
        return;
      }
      sendJson(res, 404, { error: "not found" });
    } catch (error) {
      sendJson(res, 500, { error: error instanceof Error ? error.message : "internal error" });
    }
  });
}
