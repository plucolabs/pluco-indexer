export const INIT_SQL = `
CREATE TABLE IF NOT EXISTS sync_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ranges (
  range_id NUMERIC PRIMARY KEY,
  voucher_hash TEXT NOT NULL UNIQUE,
  creator TEXT NOT NULL,
  buyer TEXT,
  range_start NUMERIC NOT NULL,
  range_end NUMERIC NOT NULL,
  price TEXT NOT NULL,
  expires_at NUMERIC NOT NULL,
  invalidated BOOLEAN NOT NULL DEFAULT FALSE,
  block_number NUMERIC NOT NULL,
  tx_hash TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS pieces (
  token_id NUMERIC PRIMARY KEY,
  creator TEXT,
  owner TEXT NOT NULL,
  token_uri TEXT,
  range_id NUMERIC REFERENCES ranges(range_id),
  minted_block NUMERIC,
  mint_tx TEXT
);

CREATE TABLE IF NOT EXISTS transfers (
  id BIGSERIAL PRIMARY KEY,
  token_id NUMERIC NOT NULL,
  from_addr TEXT NOT NULL,
  to_addr TEXT NOT NULL,
  block_number NUMERIC NOT NULL,
  tx_hash TEXT NOT NULL,
  log_index INTEGER NOT NULL,
  UNIQUE (tx_hash, log_index)
);

CREATE TABLE IF NOT EXISTS sales (
  id BIGSERIAL PRIMARY KEY,
  voucher_hash TEXT NOT NULL,
  range_id NUMERIC NOT NULL,
  token_id NUMERIC NOT NULL,
  buyer TEXT NOT NULL,
  creator TEXT NOT NULL,
  price TEXT NOT NULL,
  fee TEXT NOT NULL,
  block_number NUMERIC NOT NULL,
  tx_hash TEXT NOT NULL,
  log_index INTEGER NOT NULL,
  UNIQUE (tx_hash, log_index)
);

-- idx_sales_creator (creator) was redundant beside the lower(creator) index
-- below (every creator read is case-insensitive); drop it on existing DBs.
DROP INDEX IF EXISTS idx_sales_creator;
CREATE INDEX IF NOT EXISTS idx_sales_creator_lower ON sales (lower(creator), block_number DESC, log_index DESC);
CREATE INDEX IF NOT EXISTS idx_transfers_token ON transfers (token_id);
CREATE INDEX IF NOT EXISTS idx_pieces_owner ON pieces (owner);

CREATE TABLE IF NOT EXISTS market_listings (
  listing_id NUMERIC PRIMARY KEY,
  collection TEXT,
  token_id NUMERIC,
  seller TEXT,
  price TEXT,
  payment_token TEXT,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  block_number NUMERIC NOT NULL,
  tx_hash TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS market_offers (
  offer_id NUMERIC PRIMARY KEY,
  collection TEXT,
  token_id NUMERIC,
  bidder TEXT,
  amount TEXT,
  payment_token TEXT,
  expires_at NUMERIC,
  status TEXT NOT NULL DEFAULT 'active',
  block_number NUMERIC NOT NULL,
  tx_hash TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS market_sales (
  id BIGSERIAL PRIMARY KEY,
  kind TEXT NOT NULL,
  listing_id NUMERIC,
  offer_id NUMERIC,
  collection TEXT,
  token_id NUMERIC,
  seller TEXT,
  buyer TEXT,
  price TEXT NOT NULL,
  royalty TEXT NOT NULL,
  fee TEXT NOT NULL,
  payment_token TEXT NOT NULL,
  block_number NUMERIC NOT NULL,
  tx_hash TEXT NOT NULL,
  log_index INTEGER NOT NULL,
  UNIQUE (tx_hash, log_index)
);

CREATE TABLE IF NOT EXISTS contract_events (
  id BIGSERIAL PRIMARY KEY,
  source TEXT NOT NULL,
  event_name TEXT NOT NULL,
  address TEXT,
  args JSONB NOT NULL,
  block_number NUMERIC NOT NULL,
  tx_hash TEXT NOT NULL,
  log_index INTEGER NOT NULL,
  UNIQUE (tx_hash, log_index)
);

CREATE INDEX IF NOT EXISTS idx_market_listings_active ON market_listings (active, listing_id DESC);
CREATE INDEX IF NOT EXISTS idx_market_listings_collection ON market_listings (collection, token_id);
CREATE INDEX IF NOT EXISTS idx_market_offers_status ON market_offers (status, offer_id DESC);
CREATE INDEX IF NOT EXISTS idx_market_offers_collection ON market_offers (collection, token_id);
CREATE INDEX IF NOT EXISTS idx_market_sales_block ON market_sales (block_number DESC, log_index DESC);
CREATE INDEX IF NOT EXISTS idx_ranges_active ON ranges (range_id DESC) WHERE NOT invalidated;
-- Tombstones so a VoucherInvalidated seen before its RangeReserved
-- (partial start / out-of-order replay) still invalidates the range
-- when the reservation is indexed later.
CREATE TABLE IF NOT EXISTS invalidated_vouchers (
  voucher_hash TEXT PRIMARY KEY
);
CREATE INDEX IF NOT EXISTS idx_contract_events_name ON contract_events (source, event_name, block_number DESC);

CREATE TABLE IF NOT EXISTS collections (
  address TEXT PRIMARY KEY,
  creator TEXT,
  name TEXT,
  category TEXT,
  metadata_uri TEXT,
  source TEXT NOT NULL,
  standard TEXT,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  discovered_block NUMERIC NOT NULL,
  last_indexed_block NUMERIC
);

ALTER TABLE collections ADD COLUMN IF NOT EXISTS standard TEXT;
ALTER TABLE collections ADD COLUMN IF NOT EXISTS metadata_uri TEXT;
-- ranges.buyer predates the RangeReserved buyer field (it was always
-- stored, just never populated from the log); keep very old DBs migratable.
ALTER TABLE ranges ADD COLUMN IF NOT EXISTS buyer TEXT;

CREATE TABLE IF NOT EXISTS collection_transfers (
  id BIGSERIAL PRIMARY KEY,
  collection TEXT NOT NULL REFERENCES collections(address),
  token_id NUMERIC NOT NULL,
  from_addr TEXT NOT NULL,
  to_addr TEXT NOT NULL,
  block_number NUMERIC NOT NULL,
  tx_hash TEXT NOT NULL,
  log_index INTEGER NOT NULL,
  UNIQUE (tx_hash, log_index)
);

CREATE TABLE IF NOT EXISTS collection_tokens (
  collection TEXT NOT NULL REFERENCES collections(address),
  token_id NUMERIC NOT NULL,
  owner TEXT NOT NULL,
  updated_block NUMERIC NOT NULL,
  updated_log_index INTEGER NOT NULL,
  tx_hash TEXT NOT NULL,
  PRIMARY KEY (collection, token_id)
);

CREATE INDEX IF NOT EXISTS idx_collections_cursor ON collections (last_indexed_block);
CREATE INDEX IF NOT EXISTS idx_collections_discovered ON collections (discovered_block, address);
CREATE INDEX IF NOT EXISTS idx_collection_transfers_token ON collection_transfers (collection, token_id, block_number DESC, log_index DESC);
CREATE INDEX IF NOT EXISTS idx_collection_tokens_owner ON collection_tokens (owner);

CREATE TABLE IF NOT EXISTS collection_1155_transfers (
  id BIGSERIAL PRIMARY KEY,
  collection TEXT NOT NULL REFERENCES collections(address),
  operator TEXT NOT NULL,
  token_id NUMERIC NOT NULL,
  from_addr TEXT NOT NULL,
  to_addr TEXT NOT NULL,
  value NUMERIC NOT NULL,
  block_number NUMERIC NOT NULL,
  tx_hash TEXT NOT NULL,
  log_index INTEGER NOT NULL,
  batch_index INTEGER NOT NULL,
  UNIQUE (tx_hash, log_index, batch_index)
);

CREATE TABLE IF NOT EXISTS collection_1155_balances (
  collection TEXT NOT NULL REFERENCES collections(address),
  token_id NUMERIC NOT NULL,
  owner TEXT NOT NULL,
  balance NUMERIC NOT NULL,
  updated_block NUMERIC NOT NULL,
  updated_log_index INTEGER NOT NULL,
  updated_batch_index INTEGER NOT NULL,
  tx_hash TEXT NOT NULL,
  PRIMARY KEY (collection, token_id, owner)
);

CREATE INDEX IF NOT EXISTS idx_collection_1155_transfers_token ON collection_1155_transfers (collection, token_id, block_number DESC, log_index DESC, batch_index DESC);
CREATE INDEX IF NOT EXISTS idx_collection_1155_balances_owner ON collection_1155_balances (owner);
CREATE INDEX IF NOT EXISTS idx_collection_1155_balances_holders ON collection_1155_balances (collection, token_id) WHERE balance <> 0;
-- Chain-order markers so replays/backfills cannot move a piece owner or a
-- market listing/offer backwards, including within one block. Added with
-- ALTER so existing deployments migrate in place; NULL means pre-marker row.
ALTER TABLE pieces ADD COLUMN IF NOT EXISTS updated_block NUMERIC;
ALTER TABLE pieces ADD COLUMN IF NOT EXISTS updated_log_index INTEGER;
ALTER TABLE market_listings ADD COLUMN IF NOT EXISTS log_index INTEGER;
ALTER TABLE market_offers ADD COLUMN IF NOT EXISTS log_index INTEGER;
`;
