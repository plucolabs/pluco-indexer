# pluco-indexer

[![CI](https://img.shields.io/badge/CI-GitHub%20Actions-2088FF?logo=github)](https://github.com/plucolabs/pluco-indexer/actions)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Node](https://img.shields.io/badge/Node-22-339933?logo=node.js)](package.json)
[![Postgres](https://img.shields.io/badge/Postgres-16-4169E1?logo=postgresql)](docker-compose.yml)

Node + TypeScript service watching the PLUCO Storefront's `Transfer`, `Mint`, `VoucherRedeemed`, `RangeReserved` and `VoucherInvalidated` events on Base, writing them to Postgres with a schema migration, and exposing a small read API for pieces by token id (`GET /pieces/:tokenId`), sales by creator (`GET /sales?creator=0x...`), current listings (`GET /listings`) and health (`GET /health`). It polls in configurable chunks, checkpoints the last indexed block in `sync_state`, and skips duplicate transfers and sales by transaction hash and log index. Docker Compose brings up Postgres for local development.

## Run locally

```bash
docker compose up -d postgres
DATABASE_URL=postgres://pluco:pluco@localhost:5432/pluco \
STOREFRONT_ADDRESS=0x... START_BLOCK=0 npm run dev
```

## API

- `GET /health`
- `GET /pieces/:tokenId`
- `GET /sales?creator=0x...`
- `GET /listings`

## Test

`npm test` runs handler and API tests against an in-memory repository, plus Postgres repository tests when `TEST_DATABASE_URL` is set (the CI workflow provides a Postgres service).
