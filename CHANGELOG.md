# Changelog

## 0.6.3

- Full comb. Aligned ahead of the next pluco-core version (watching a topic the deployed contracts never emit is harmless): storefront `ContractURIUpdated` is recorded in `contract_events` with source `storefront`, and registry `CollectionNameCategoryUpdated` updates stored name/category from the log itself (empty category included, metadata URI preserved) and is recorded verbatim; `CollectionStatusChanged` is now recorded too, so activation history survives, not just the current flag. Drift tests pass against the in-flight core artifacts as well as core 9a7c378 signatures for every other contract.
- API correctness: `/market/offers` excludes offers past `expiresAt` (`acceptOffer` reverts after expiry even before `OfferExpired` is emitted), `/listings` excludes time-expired voucher ranges, and `/market/listings` hides `PriceUpdated` placeholders until their `Listed` event fills the collection. `?offset=` is capped at 1,000,000 (deep offsets scan-and-discard in Postgres), zero-padded token ids canonicalize instead of failing the uint256 check, the per-IP rate-limit window map is hard-capped with oldest-window eviction, and the server caps concurrent connections.
- RPC resilience: `getBlockNumber` and registry `get()` re-reads retry rate-limit/timeout failures with the same backoff as `getLogs`, so one 429 no longer loses a whole `RUN_ONCE` slot; registry re-reads for a chunk run with bounded parallelism (10) instead of one round-trip per collection. `maxRetries`/`retryDelayMs` are capped so backoff cannot overflow `setTimeout` into a busy loop.
- Database load: collection polling reads the collections table once per poll and tracks cursors locally across chunks (was one full read per chunk during backfill). Poll failure backoff never runs faster than `POLL_MS`, so the 15-minute free-tier cadence no longer collapses to 60s during an outage and keeps Neon compute awake. The redundant `idx_sales_creator` index is dropped (every creator read uses the `lower(creator)` index).
- Voucher invalidation: the `invalidated_vouchers` tombstone is authoritative on read and on range replay, so an overlapping-run race that misses the `ranges.invalidated` flag update still reads invalidated.
- Log safety: error summaries redact connection URLs (RPC API keys, database passwords) before reaching host logs, and `BASE_RPC_URL` config errors no longer echo the value. `START_BLOCK=0` warns loudly (genesis backfill footgun on Base), a second shutdown signal exits immediately instead of waiting out a long backfill chunk, and docker compose passes `RUN_ONCE` through instead of silently serving.
- Parity/validation: in-memory pagination validates page options exactly like Postgres (negative offset throws instead of slicing from the end), mint range attribution picks the highest containing rangeId in both repositories, `withRetry` validates its options, and `noUnusedLocals`/`noUnusedParameters` are on.

## 0.6.2

- Aligned to pluco-core 9a7c378 (since 8de1554).
- Storefront `RangeReserved` gains `buyer` (non-indexed, after `creator`): ABI/decode updated, the buyer is stored in the existing `ranges.buyer` column (migration adds it to very old databases; replays backfill a null buyer) and exposed on `GET /listings`. The old signature would not have matched the new logs at all.
- Marketplace `Delisted` is now emitted on every listing close (cancel, buy, acceptOffer closing the token's listing, relist superseding one), always before the `Sold`/`OfferAccepted`/`Listed` log of the same transaction. The handler was already idempotent and (block, logIndex)-guarded; verified by tests that Delisted-then-Sold, Sold-then-Delisted replay, acceptOffer, cancel and relist each close the listing exactly once with no double-counted sale and no resurrection. The guarded `buy(listingId, maxPrice, expectedPaymentToken)` overload leaves `Sold` unchanged (signature pinned in tests).
- Registry `setNameCategory` emits `CollectionMetadataUpdated(collection, metadataURI)` without the new name/category, so the poller now re-reads `get(collection)` (at the confirmed head, latest as fallback, cached per collection per chunk) for `CollectionRegistered`/`CollectionMetadataUpdated` and overwrites stored name/category/artist/metadata URI — an empty category overwrites too. A failed re-read aborts the chunk before applying or advancing the cursor. `collections.metadata_uri` is stored (additive migration) and exposed as `metadataUri` on `GET /collections`; `CollectionRegistered` now also fills it via the same re-read. Permissionless `syncArtist` still emits the unchanged `CollectionArtistChanged` (no `ArtistSynced` event exists in core), already handled.
- Factory `collectionsPage` is read-only and the new core errors/constants emit nothing: no indexing change. Event drift tests pass against the 9a7c378 forge artifacts (`PLUCO_CORE_OUT`).

## 0.6.1

- Aligned to pluco-core 8de1554 (deploy-readiness comb): no event signature changed, so coverage is unchanged and drift tests still pass.
- Read API rate limiting: per-client-IP fixed window (`API_RATE_LIMIT_PER_MIN`, default 600, `0` disables; `/health` and `OPTIONS` exempt), excess returns `429` with `Retry-After`. Token ids above uint256 return `400` instead of reaching Postgres.
- Cursor is forward-only in both repositories: an overlapping slower `RUN_ONCE` run finishing late can no longer rewind `last_indexed_block` and force a re-index.
- Voucher invalidation tombstones (`invalidated_vouchers`): a `VoucherInvalidated` seen before its `RangeReserved` (partial start / out-of-order replay) still invalidates the range when it is indexed later.
- Factory-created collections backfill transfers from their creation block instead of `START_BLOCK` (they cannot have earlier transfers); registry/marketplace discoveries keep `START_BLOCK`. Configured collections are only ensured when missing, removing a database write from every poll. Confirmations beyond head with a null-cursor collection no longer issue an invalid `getLogs` range.
- In-memory repository pagination parity with Postgres for market sales, collection tokens and ERC-1155 balances (previously ignored `limit`/`offset`).
- Config validation: hostless `DATABASE_URL` rejected (pg would silently default to localhost), `START_BLOCK` capped at 1,000,000,000, `COLLECTION_ADDRESSES` capped at 1000, credentialed `CORS_ORIGIN` rejected.
- Schema: `invalidated_vouchers` table, composite market-sales ordering index, partial active-ranges index, collections discovery-order index. API listen failure now exits the process so the host restarts it instead of polling with no API.

## 0.6.0

- Free-host deploy prep (`docs/DEPLOY-FREE.md`): honest verdict that Cloudflare Workers Free (10 ms CPU, 50 subrequests per invocation) and D1 (SQLite) cannot run this Postgres poller, and the genuinely free architecture that fits — Neon Free Postgres (no card, 1 GB, 100 CU-hours/month) with a 15-minute scheduled run, including the cadence math (continuous polling keeps Neon compute awake ~182 CU-hours/month and gets suspended mid-month; 15-minute runs fit) and production environment (`START_BLOCK` at the deployment block, `CONFIRMATIONS=12`). Deploy itself still needs the unified contracts deployed on Base plus provider sign-ins for the database/host secrets.
- `RUN_ONCE=1` scheduled-job mode: migrate, index to head once, log the cursor, exit — no API server. `npm run index:once` wraps it.
- Startup migration retries with exponential backoff so a waking scale-to-zero Postgres does not crash-loop the service or kill a one-shot run.
- Production `Dockerfile` (multi-stage, `npm ci`, non-root, healthcheck) and `.dockerignore`; docker compose now builds that image instead of mounting source and installing at runtime, and passes through `PG_POOL_MAX`/`CORS_ORIGIN`.
- Read API is browser-callable: CORS headers plus `OPTIONS` preflight (`CORS_ORIGIN`: `*` default, `none`, or one http(s) origin), `Allow` on 405, `x-content-type-options: nosniff`.
- `PG_POOL_MAX` config (default 10) for small free/serverless Postgres pools; Neon-style `DATABASE_URL` with `sslmode=verify-full` covered by tests.
- CI workflow hardening prepared locally (npm ci against the lockfile, Node from `.nvmrc`, only pull-request runs cancel in progress, checkout credentials not persisted); the GitHub App cannot push workflow files, so that change rides separately from this release push.

## 0.5.1

- Aligned to pluco-core b46ac3e (adversarial comb): watched collections no longer watch the removed `PlucoCollection` `TreasurySet`/`FeeSet` events (collection fee/treasury are immutable at deploy; both events still exist on Storefront/Marketplace/Factory and stay watched there), and now record `DefaultRoyaltyUpdated` and `WithdrawnTo`. Storefront and Marketplace `WithdrawnTo` (the `withdrawTo` credit escape hatch) are watched and recorded in `contract_events` with their source. Event drift tests cover the new signatures and assert the dead collection events stay gone.

## 0.5.0

- Full event coverage: watched collections now also record every `PlucoCollection` admin/mint event (`ArtMinted`, `ContractURIUpdated`, `SaleToggled`, `ProvenanceCommitted`, `FeeAccrued`, `ProceedsWithdrawn`, `Withdrawn`, `TreasurySet`, `FeeSet`, approvals, metadata updates) plus ERC-1155 `URI`, and optional `ATTESTATION_ADDRESS` records `PlucoCreatorAttestation` claim events — all verbatim in `contract_events` with their source. Drift tests now cover Collection and CreatorAttestation artifacts too.
- Idempotency/ordering: storefront piece owners are chain-order guarded (mint/transfer replays cannot undo a secondary sale); mint range attribution uses the containing range instead of the creator's latest and fills `range_id` when the Transfer created the piece first; market listing/offer guards use (block, logIndex) so same-block replays cannot resurrect closed rows; placeholders backfill fields and sale enrichment when the listing/offer arrives after its sale; `CollectionArtistChanged` updates the stored creator; config-discovered collections upgrade to their registry/factory/marketplace source; discovery never registers the configured core contracts as collections.
- Reorg/RPC honesty: removed core-contract logs are skipped instead of applied; pending logs without block identity are skipped; a single dense block splits the event set instead of stalling; `CONFIRMATIONS` beyond head indexes nothing; collection `getLogs` batches cap at 50 addresses; RPC transport has a 30s timeout with the indexer's own retry/backoff; poll failures back off exponentially in `main`.
- Config validation: zero and duplicate core addresses rejected, collection/core address clashes rejected, `BASE_RPC_URL`/`DATABASE_URL` scheme-checked, empty env values mean unset, strict integer parsing, `POLL_MS`/`CHUNK_SIZE`/`CONFIRMATIONS` capped, collection addresses deduplicated.
- API: list endpoints paginate (`?limit=` 1–1000, `?offset=`), `/health` reports `lastIndexedBlock` and fails when the database is down, `HEAD` supported, token ids normalized, 500s no longer leak internal error text, server timeouts set.
- Schema/ops: migration runs under an advisory lock in a transaction; new chain-order marker columns migrate in place; `lower(creator)` sales index; pool idle-error handler and graceful shutdown in `main`; docker compose passes through every config variable.

## 0.4.0

- ERC-1155 collection watching: `TransferSingle`/`TransferBatch` logs are polled on every discovered/configured collection under the same per-collection cursors as ERC-721 `Transfer`. Movements land in `collection_1155_transfers` (deduplicated by `tx_hash`, `log_index`, `batch_index`, so replays cannot double-count) and maintain `collection_1155_balances` per (collection, tokenId, owner) as summed deltas with a forward-only chain-order marker — backfills converge in any arrival order, the zero address holds no balance, sold-out holders read 0. Reorg-removed logs revert the whole log (every batch entry) and rewind balance markers to the latest surviving transfer. Collections gain a detected `standard` (`erc721`/`erc1155`). New API: `/collections/:address/balances`, `/collections/:address/tokens/:tokenId/balances`, `/collections/:address/tokens/:tokenId/balances/:owner`.

## 0.3.0

- Collection Transfer watching: collections are discovered from `PlucoRegistry.CollectionRegistered` (`REGISTRY_ADDRESS`), `PlucoFactory.CollectionCreated` (`FACTORY_ADDRESS`), marketplace `Listed`/`OfferMade`, or `COLLECTION_ADDRESSES` config, and each collection's ERC-721 `Transfer` logs are polled under its own resumable cursor (`collections.last_indexed_block`, batched by shared cursor). Secondary-sale transfers rewrite `collection_tokens.owner` (chain-order guarded, so replays cannot overwrite newer owners); reorg-removed logs revert ownership to the previous transfer. New tables `collections`, `collection_transfers`, `collection_tokens`; new API `/collections`, `/collections/:address/tokens`, `/collections/:address/tokens/:tokenId`.
- RPC resilience for every `getLogs`: oversized ranges halve recursively, rate-limit/timeout failures retry with exponential backoff; other errors still abort without advancing cursors. Optional `CONFIRMATIONS` keeps indexing behind head.

## 0.2.0

- Aligned to the unified pluco-core contracts: storefront references renamed from the previous storefront contract to `PlucoStorefront`, and all of its events are now indexed (admin events recorded in `contract_events`).
- PlucoMarketplace indexing: set `MARKETPLACE_ADDRESS` to index `Listed`/`PriceUpdated`/`Delisted`/`Sold` and `OfferMade`/`OfferCancelled`/`OfferExpired`/`OfferAccepted` into `market_listings`, `market_offers` and `market_sales` (sale rows enriched from the listing/offer for fields the event omits), polled in chain order under the same cursor. New read API: `/market/listings`, `/market/offers`, `/market/sales`.
- Event-signature drift tests against the pluco-core forge artifacts (skipped without a sibling core build).
- Config validation (`src/config.ts`): addresses, `CHUNK_SIZE > 0` (a zero chunk previously looped forever), `START_BLOCK`, `PORT` and `POLL_MS` are validated by variable name at startup and in `pollOnce`.
- All dependencies pinned exactly (Node 22.18+) and `package-lock.json` committed; docker compose installs with `npm ci`.

## 0.1.0

- Initial release: Base event polling with Postgres storage, cursor checkpointing, duplicate suppression and the read API (`/health`, `/pieces/:tokenId`, `/sales`, `/listings`).
- Creator address validation on `/sales`.
- Cursor and error-path tests (failed `getLogs`, cursor ahead of head, start block ahead of head).
