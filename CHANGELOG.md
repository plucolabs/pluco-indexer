# Changelog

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
