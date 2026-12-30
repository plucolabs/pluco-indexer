# Changelog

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
