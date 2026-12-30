# pluco-indexer

[![CI](https://img.shields.io/badge/CI-GitHub%20Actions-2088FF?logo=github)](https://github.com/plucolabs/pluco-indexer/actions)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Node](https://img.shields.io/badge/Node-22-339933?logo=node.js)](package.json)
[![Postgres](https://img.shields.io/badge/Postgres-16-4169E1?logo=postgresql)](docker-compose.yml)

Node + TypeScript service watching the unified pluco-core contracts on Base — `PlucoStorefront` (`RangeReserved`, `Mint`, `VoucherRedeemed`, `VoucherInvalidated`, `Transfer`, plus admin events) and, when `MARKETPLACE_ADDRESS` is set, `PlucoMarketplace` (`Listed`, `PriceUpdated`, `Delisted`, `Sold`, `OfferMade`, `OfferCancelled`, `OfferExpired`, `OfferAccepted`, plus admin events) — writing them to Postgres with an auto-applied schema migration, and exposing a small read API. Both contracts are polled in configurable chunks under one `sync_state` cursor, logs are applied in chain order across contracts, and duplicate transfers/sales are skipped by transaction hash and log index. Individual collection contracts are also watched: collections discovered via `PlucoRegistry` (`REGISTRY_ADDRESS`), `PlucoFactory` (`FACTORY_ADDRESS`), marketplace listings/offers, or `COLLECTION_ADDRESSES` each get their own resumable cursor, and their ERC-721 `Transfer` logs keep `collection_tokens.owner` current through secondary sales, and their ERC-1155 `TransferSingle`/`TransferBatch` logs maintain per-owner balances in `collection_1155_balances`. Each collection's detected `standard` (`erc721`/`erc1155`) is exposed on `/collections`. Event signatures are drift-tested against the pluco-core forge artifacts when a sibling core build is present (`test/events.test.ts`).

## Run locally

```bash
docker compose up -d postgres
DATABASE_URL=postgres://pluco:pluco@localhost:5432/pluco \
STOREFRONT_ADDRESS=0x... START_BLOCK=0 npm run dev
```

`docker compose up` runs Postgres and the indexer together. The schema is applied on startup via `PgRepository.migrate()`.

## Configuration

- `DATABASE_URL` — Postgres connection string (required)
- `STOREFRONT_ADDRESS` — PlucoStorefront address (required)
- `MARKETPLACE_ADDRESS` — PlucoMarketplace address (optional; enables marketplace listing/offer/sale indexing)
- `REGISTRY_ADDRESS` — PlucoRegistry address (optional; `CollectionRegistered` discovers collections to watch)
- `FACTORY_ADDRESS` — PlucoFactory address (optional; `CollectionCreated` discovers collections to watch)
- `COLLECTION_ADDRESSES` — extra ERC-721/ERC-1155 collection contracts to watch, comma-separated (optional)
- `CONFIRMATIONS` — blocks to stay behind head for reorg safety (default `0`)
- `BASE_RPC_URL` — Base RPC endpoint (default `https://mainnet.base.org`)
- `START_BLOCK` — first block to index (default `0`)
- `CHUNK_SIZE` — blocks per `getLogs` call (default `2000`)
- `PORT` — API port (default `8787`)
- `POLL_MS` — delay between polls (default `4000`)

## API

```bash
curl http://localhost:8787/health
curl http://localhost:8787/pieces/1
curl "http://localhost:8787/sales?creator=0x1111111111111111111111111111111111111111"
curl http://localhost:8787/listings
curl http://localhost:8787/market/listings
curl http://localhost:8787/market/offers
curl http://localhost:8787/market/sales
curl http://localhost:8787/collections
curl http://localhost:8787/collections/0x00000000000000000000000000000000000000aa/tokens/1
curl http://localhost:8787/collections/0x00000000000000000000000000000000000000aa/balances
curl http://localhost:8787/collections/0x00000000000000000000000000000000000000aa/tokens/1/balances
```

- `GET /health` — `{ "ok": true }`
- `GET /pieces/:tokenId` — piece row, or 404 when unknown
- `GET /sales?creator=0x...` — sales for a creator address (400 when `creator` is missing or not a 20-byte hex address)
- `GET /listings` — reserved storefront ranges, excluding invalidated vouchers
- `GET /market/listings` — active PlucoMarketplace listings
- `GET /market/offers` — active PlucoMarketplace offers
- `GET /market/sales` — latest 100 marketplace sales (`Sold` + `OfferAccepted`); fields the event does not carry (collection/tokenId/seller or bidder) are enriched from the indexed listing/offer when known, otherwise `null`
- `GET /collections` — discovered/configured collections with their per-collection cursors
- `GET /collections/:address/tokens` — current owners for a collection's tokens
- `GET /collections/:address/tokens/:tokenId` — current owner row, or 404 when unknown
- `GET /collections/:address/balances` — non-zero ERC-1155 balances for a collection, ordered by tokenId then owner
- `GET /collections/:address/tokens/:tokenId/balances` — non-zero ERC-1155 holders of one token
- `GET /collections/:address/tokens/:tokenId/balances/:owner` — one ERC-1155 balance row (0 for a sold-out holder), or 404 when never seen

## Data model

Tables are created by `src/schema.ts`: `ranges` (one row per reserved voucher range), `pieces` (current owner, creator, mint metadata), `transfers` (deduplicated by `tx_hash`, `log_index`), `sales` (storefront voucher sales, deduplicated the same way), `market_listings` / `market_offers` (current marketplace state; block-number-guarded upserts so replays cannot resurrect closed rows), `market_sales` (deduplicated marketplace sales), `contract_events` (admin/auxiliary events recorded verbatim with their `source`), `collections` (discovered collection contracts, each with its own `last_indexed_block` cursor), `collection_transfers` (per-collection Transfer logs, deduplicated by `tx_hash`, `log_index`), `collection_tokens` (current owner per collection token, chain-order guarded so secondary sales win and replays cannot overwrite), `collection_1155_transfers` (ERC-1155 movements, deduplicated by `tx_hash`, `log_index`, `batch_index`), `collection_1155_balances` (per-owner ERC-1155 balances as summed deduplicated deltas with a forward-only chain-order marker; zero rows kept, zero address holds none) and `sync_state` (`last_indexed_block` cursor).

Collection discovery: registry/factory events, marketplace `Listed`/`OfferMade`, and `COLLECTION_ADDRESSES`. A newly discovered collection backfills transfers from `START_BLOCK` under its own cursor (batched with other collections sharing that cursor), so set `START_BLOCK` at or before the earliest collection activity you need. Reorg-removed Transfer logs revert ownership to the previous transfer, and reorg-removed `TransferSingle`/`TransferBatch` logs revert every batch entry's balance delta; `CONFIRMATIONS` additionally keeps indexing behind head. `getLogs` range caps halve the chunk recursively and rate limits retry with backoff — cursors never advance past a failed range.

## Scripts

- `npm run dev` — tsx watch mode
- `npm run build` — tsc build to `dist/`
- `npm run typecheck` — `tsc --noEmit`
- `npm start` — run `dist/main.js`
- `npm test` — vitest (storefront + marketplace handler, API, config and cursor tests against an in-memory repository, event-signature drift tests when the pluco-core artifacts are present, plus Postgres tests when `TEST_DATABASE_URL` is set)
- `npm run test:coverage` — vitest with v8 coverage

## Licence

MIT
