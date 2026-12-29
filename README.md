# pluco-indexer

[![CI](https://img.shields.io/badge/CI-GitHub%20Actions-2088FF?logo=github)](https://github.com/plucolabs/pluco-indexer/actions)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Node](https://img.shields.io/badge/Node-22-339933?logo=node.js)](package.json)
[![Postgres](https://img.shields.io/badge/Postgres-16-4169E1?logo=postgresql)](docker-compose.yml)

Node + TypeScript service watching the PLUCO Storefront's `Transfer`, `Mint`, `VoucherRedeemed`, `RangeReserved` and `VoucherInvalidated` events on Base, writing them to Postgres with an auto-applied schema migration, and exposing a small read API. It polls in configurable chunks, checkpoints the last indexed block in `sync_state`, and skips duplicate transfers and sales by transaction hash and log index.

## Run locally

```bash
docker compose up -d postgres
DATABASE_URL=postgres://pluco:pluco@localhost:5432/pluco \
STOREFRONT_ADDRESS=0x... START_BLOCK=0 npm run dev
```

`docker compose up` runs Postgres and the indexer together. The schema is applied on startup via `PgRepository.migrate()`.

## Configuration

- `DATABASE_URL` — Postgres connection string (required)
- `STOREFRONT_ADDRESS` — PLUCOStorefrontV2 address (required)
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
```

- `GET /health` — `{ "ok": true }`
- `GET /pieces/:tokenId` — piece row, or 404 when unknown
- `GET /sales?creator=0x...` — sales for a creator address (400 when `creator` is missing or not a 20-byte hex address)
- `GET /listings` — reserved ranges, excluding invalidated vouchers

## Data model

Tables are created by `src/schema.ts`: `ranges` (one row per reserved voucher range), `pieces` (current owner, creator, mint metadata), `transfers` (deduplicated by `tx_hash`, `log_index`), `sales` (deduplicated the same way) and `sync_state` (`last_indexed_block` cursor).

## Scripts

- `npm run dev` — tsx watch mode
- `npm run build` — tsc build to `dist/`
- `npm run typecheck` — `tsc --noEmit`
- `npm start` — run `dist/main.js`
- `npm test` — vitest (handler, API and cursor tests against an in-memory repository, plus Postgres tests when `TEST_DATABASE_URL` is set)
- `npm run test:coverage` — vitest with v8 coverage

## Licence

MIT
