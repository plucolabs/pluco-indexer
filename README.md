# pluco-indexer

[![CI](https://img.shields.io/badge/CI-GitHub%20Actions-2088FF?logo=github)](https://github.com/plucolabs/pluco-indexer/actions)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Node](https://img.shields.io/badge/Node-22-339933?logo=node.js)](package.json)
[![Postgres](https://img.shields.io/badge/Postgres-16-4169E1?logo=postgresql)](docker-compose.yml)

Node + TypeScript service watching the unified pluco-core contracts on Base — `PlucoStorefront` (`RangeReserved`, `Mint`, `VoucherRedeemed`, `VoucherInvalidated`, `Transfer`, plus admin events) and, when `MARKETPLACE_ADDRESS` is set, `PlucoMarketplace` (`Listed`, `PriceUpdated`, `Delisted`, `Sold`, `OfferMade`, `OfferCancelled`, `OfferExpired`, `OfferAccepted`, plus admin events) — writing them to Postgres with an auto-applied schema migration, and exposing a small read API. Both contracts are polled in configurable chunks under one `sync_state` cursor, logs are applied in chain order across contracts, and duplicate transfers/sales are skipped by transaction hash and log index. Event signatures are drift-tested against the pluco-core forge artifacts when a sibling core build is present (`test/events.test.ts`).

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
```

- `GET /health` — `{ "ok": true }`
- `GET /pieces/:tokenId` — piece row, or 404 when unknown
- `GET /sales?creator=0x...` — sales for a creator address (400 when `creator` is missing or not a 20-byte hex address)
- `GET /listings` — reserved storefront ranges, excluding invalidated vouchers
- `GET /market/listings` — active PlucoMarketplace listings
- `GET /market/offers` — active PlucoMarketplace offers
- `GET /market/sales` — latest 100 marketplace sales (`Sold` + `OfferAccepted`); fields the event does not carry (collection/tokenId/seller or bidder) are enriched from the indexed listing/offer when known, otherwise `null`

## Data model

Tables are created by `src/schema.ts`: `ranges` (one row per reserved voucher range), `pieces` (current owner, creator, mint metadata), `transfers` (deduplicated by `tx_hash`, `log_index`), `sales` (storefront voucher sales, deduplicated the same way), `market_listings` / `market_offers` (current marketplace state; block-number-guarded upserts so replays cannot resurrect closed rows), `market_sales` (deduplicated marketplace sales), `contract_events` (admin/auxiliary events from either contract — `Withdrawn`, `FeeSet`, `TreasurySet`, `RoyaltySet`, `VoucherSignerSet`, `RegistrySet`, `PaymentTokenSet`, `OwnershipTransferred`, `Paused`/`Unpaused`, approvals, metadata updates — recorded verbatim with their `source`, since several names exist on both contracts with different shapes) and `sync_state` (`last_indexed_block` cursor).

Not indexed: `Transfer` events from individual collection contracts (only the storefront's own ERC-721 transfers are watched), so secondary-market ownership changes appear in `market_sales` but do not rewrite `pieces.owner`. Add collection addresses to the poll targets if that becomes needed.

## Scripts

- `npm run dev` — tsx watch mode
- `npm run build` — tsc build to `dist/`
- `npm run typecheck` — `tsc --noEmit`
- `npm start` — run `dist/main.js`
- `npm test` — vitest (storefront + marketplace handler, API, config and cursor tests against an in-memory repository, event-signature drift tests when the pluco-core artifacts are present, plus Postgres tests when `TEST_DATABASE_URL` is set)
- `npm run test:coverage` — vitest with v8 coverage

## Licence

MIT
