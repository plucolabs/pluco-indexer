# pluco-indexer

[![CI](https://img.shields.io/badge/CI-GitHub%20Actions-2088FF?logo=github)](https://github.com/plucolabs/pluco-indexer/actions)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Node](https://img.shields.io/badge/Node-22-339933?logo=node.js)](package.json)
[![Postgres](https://img.shields.io/badge/Postgres-16-4169E1?logo=postgresql)](docker-compose.yml)

Node + TypeScript service watching the unified pluco-core contracts on Base — `PlucoStorefront` (`RangeReserved`, `Mint`, `VoucherRedeemed`, `VoucherInvalidated`, `Transfer`, plus admin events including `ContractURIUpdated`) and, when `MARKETPLACE_ADDRESS` is set, `PlucoMarketplace` (`Listed`, `PriceUpdated`, `Delisted`, `Sold`, `OfferMade`, `OfferCancelled`, `OfferExpired`, `OfferAccepted`, plus admin events) — writing them to Postgres with an auto-applied schema migration, and exposing a small read API. Both contracts are polled in configurable chunks under one `sync_state` cursor, logs are applied in chain order across contracts, and duplicate transfers/sales are skipped by transaction hash and log index. Individual collection contracts are also watched: collections discovered via `PlucoRegistry` (`REGISTRY_ADDRESS`), `PlucoFactory` (`FACTORY_ADDRESS`), marketplace listings/offers, or `COLLECTION_ADDRESSES` each get their own resumable cursor, and their ERC-721 `Transfer` logs keep `collection_tokens.owner` current through secondary sales, their ERC-1155 `TransferSingle`/`TransferBatch` logs maintain per-owner balances in `collection_1155_balances`, and their `PlucoCollection` admin/mint events (`ArtMinted`, `ContractURIUpdated`, `SaleToggled`, `ProvenanceCommitted`, `FeeAccrued`, `DefaultRoyaltyUpdated`, `ProceedsWithdrawn`, `Withdrawn`, `WithdrawnTo`, approvals, metadata updates) are recorded verbatim in `contract_events` with source `collection`. When `ATTESTATION_ADDRESS` is set, `PlucoCreatorAttestation` claim events are recorded the same way with source `attestation`. Every event of every pluco-core contract is covered; signatures are drift-tested against the core forge artifacts. Each collection's detected `standard` (`erc721`/`erc1155`) is exposed on `/collections`. Event signatures are drift-tested against the pluco-core forge artifacts when a sibling core build is present (`test/events.test.ts`).

## Run locally

```bash
docker compose up -d postgres
DATABASE_URL=postgres://pluco:pluco@localhost:5432/pluco \
STOREFRONT_ADDRESS=0x... START_BLOCK=0 npm run dev
```

`docker compose up` builds the production `Dockerfile` and runs Postgres and the indexer together. The schema is applied on startup via `PgRepository.migrate()` (retried with backoff, so a waking serverless Postgres does not crash-loop the service).

## Configuration

- `DATABASE_URL` — Postgres connection string (required)
- `STOREFRONT_ADDRESS` — PlucoStorefront address (required)
- `MARKETPLACE_ADDRESS` — PlucoMarketplace address (optional; enables marketplace listing/offer/sale indexing)
- `REGISTRY_ADDRESS` — PlucoRegistry address (optional; `CollectionRegistered` discovers collections to watch, and registry metadata/name/category changes are re-read via `get(collection)`; `CollectionNameCategoryUpdated` is also watched so name/category land from the log itself on registries that emit it)
- `FACTORY_ADDRESS` — PlucoFactory address (optional; `CollectionCreated` discovers collections to watch)
- `ATTESTATION_ADDRESS` — PlucoCreatorAttestation address (optional; creator claim events recorded in `contract_events`)
- `COLLECTION_ADDRESSES` — extra ERC-721/ERC-1155 collection contracts to watch, comma-separated (optional)
- `CONFIRMATIONS` — blocks to stay behind head for reorg safety (default `0`; a small value such as `12` is recommended in production — see Reorgs below)
- `BASE_RPC_URL` — Base RPC endpoint (default `https://mainnet.base.org`)
- `START_BLOCK` — first block to index (default `0`)
- `CHUNK_SIZE` — blocks per `getLogs` call (default `2000`)
- `PORT` — API port (default `8787`)
- `POLL_MS` — delay between polls (default `4000`)
- `RUN_ONCE` — `1` indexes to head once and exits instead of serving the API/poll loop (scheduled-job hosts; cursors make runs resumable)
- `PG_POOL_MAX` — Postgres pool size (default `10`; keep small, e.g. `5`, on free/serverless Postgres)
- `CORS_ORIGIN` — read-API CORS origin: `*` (default), `none`, or one http(s) origin
- `API_RATE_LIMIT_PER_MIN` — per-IP read-API requests per minute (default `600`, `0` disables; `/health` and preflight exempt, excess returns `429` with `Retry-After`)

## Deploying free

See [docs/DEPLOY-FREE.md](docs/DEPLOY-FREE.md): Neon Free Postgres plus this repo's Docker image as a 15-minute scheduled `RUN_ONCE=1` job (or serve mode with `POLL_MS=900000`), why Cloudflare Workers/D1 cannot run this service, the cadence math that keeps Neon compute inside its free allowance, and the exact production environment. Set `START_BLOCK` to the contract deployment block, never `0` on Base.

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

- `GET /health` — `{ "ok": true, "lastIndexedBlock": "123" }` (`null` before the first poll; 500 when the database is unreachable)
- `GET /pieces/:tokenId` — piece row, or 404 when unknown
- `GET /sales?creator=0x...` — sales for a creator address (400 when `creator` is missing or not a 20-byte hex address)
- `GET /listings` — reserved storefront ranges (including the voucher `buyer` from `RangeReserved`), excluding invalidated and time-expired vouchers (redeem reverts after `expiresAt`)
- `GET /market/listings` — active PlucoMarketplace listings with a known collection (a `PriceUpdated` placeholder from a partial start stays hidden until its `Listed` event fills it)
- `GET /market/offers` — active PlucoMarketplace offers that have not passed `expiresAt` (`acceptOffer` reverts after expiry, whether or not `OfferExpired` has been emitted)
- `GET /market/sales` — latest marketplace sales (default 100) (`Sold` + `OfferAccepted`); fields the event does not carry (collection/tokenId/seller or bidder) are enriched from the indexed listing/offer when known, otherwise `null`
- `GET /collections` — discovered/configured collections with their per-collection cursors, registry name/category and `metadataUri` (kept current by re-reading the registry on `CollectionMetadataUpdated`, since `setNameCategory` does not put the new name/category in the log)
- `GET /collections/:address/tokens` — current owners for a collection's tokens
- `GET /collections/:address/tokens/:tokenId` — current owner row, or 404 when unknown
- `GET /collections/:address/balances` — non-zero ERC-1155 balances for a collection, ordered by tokenId then owner
- `GET /collections/:address/tokens/:tokenId/balances` — non-zero ERC-1155 holders of one token
- `GET /collections/:address/tokens/:tokenId/balances/:owner` — one ERC-1155 balance row (0 for a sold-out holder), or 404 when never seen

The API sends CORS headers (`CORS_ORIGIN`) and answers `OPTIONS` preflight so the pluco web app can call it cross-origin from the browser. List endpoints accept `?limit=` (1–1000, default 1000; `/market/sales` defaults to 100) and `?offset=` (0–1000000; deep offsets force the database to scan and discard skipped rows); invalid values return 400, as do token ids above uint256 (zero-padded ids are canonicalized). `HEAD` mirrors `GET` without a body. Requests are rate-limited per client IP (`API_RATE_LIMIT_PER_MIN`).

## Data model

Tables are created by `src/schema.ts`: `ranges` (one row per reserved voucher range), `pieces` (current owner, creator, mint metadata), `transfers` (deduplicated by `tx_hash`, `log_index`), `sales` (storefront voucher sales, deduplicated the same way), `market_listings` / `market_offers` (current marketplace state; (block, logIndex)-guarded upserts so same-block replays cannot resurrect closed rows, and sale enrichment backfills when a listing/offer is indexed after its sale), `market_sales` (deduplicated marketplace sales), `contract_events` (admin/auxiliary events recorded verbatim with their `source`), `collections` (discovered collection contracts, each with its own `last_indexed_block` cursor), `collection_transfers` (per-collection Transfer logs, deduplicated by `tx_hash`, `log_index`), `collection_tokens` (current owner per collection token, chain-order guarded so secondary sales win and replays cannot overwrite), `collection_1155_transfers` (ERC-1155 movements, deduplicated by `tx_hash`, `log_index`, `batch_index`), `collection_1155_balances` (per-owner ERC-1155 balances as summed deduplicated deltas with a forward-only chain-order marker; zero rows kept, zero address holds none) and `sync_state` (`last_indexed_block` cursor).

Collection discovery: registry/factory events, marketplace `Listed`/`OfferMade`, and `COLLECTION_ADDRESSES`. A newly discovered collection backfills transfers from `START_BLOCK` under its own cursor (batched with other collections sharing that cursor), so set `START_BLOCK` at or before the earliest collection activity you need. Reorg-removed Transfer logs revert ownership to the previous transfer, and reorg-removed `TransferSingle`/`TransferBatch` logs revert every batch entry's balance delta; removed logs from the core contracts are never applied as canonical. A log that was already indexed and is then reorged out is not rewound (the cursor has passed it), so run with `CONFIRMATIONS` set (e.g. `12`) in production. `getLogs` range caps halve the chunk recursively — and split the event set for a single dense block — rate limits retry with backoff (including the head read and registry re-reads, so one 429 does not lose a `RUN_ONCE` slot), and cursors never advance past a failed range. Collection polling reads the collections table once per poll and tracks cursors locally across chunks. Poll failure backoff never runs faster than `POLL_MS`, so a long free-tier interval still lets serverless Postgres scale to zero during an outage, and error logs redact connection URLs (RPC keys and database passwords never reach host logs). Changing `START_BLOCK` after the first run does not backfill earlier blocks; reset the cursor/`collections.last_indexed_block` rows to re-index. Indexing from a `START_BLOCK` after a contract's early activity yields partial state (unknown fields stay `null`, ERC-1155 balances can read negative until their mints are indexed) rather than invented data.

## Scripts

- `npm run dev` — tsx watch mode
- `npm run build` — tsc build to `dist/`
- `npm run typecheck` — `tsc --noEmit`
- `npm start` — run `dist/main.js`
- `npm run index:once` — one indexing pass to head, then exit (`RUN_ONCE=1`)
- `npm test` — vitest (storefront + marketplace handler, API, config and cursor tests against an in-memory repository, event-signature drift tests when the pluco-core artifacts are present, plus Postgres tests when `TEST_DATABASE_URL` is set)
- `npm run test:coverage` — vitest with v8 coverage

## Licence

MIT
