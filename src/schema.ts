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

CREATE INDEX IF NOT EXISTS idx_sales_creator ON sales (creator);
CREATE INDEX IF NOT EXISTS idx_transfers_token ON transfers (token_id);
CREATE INDEX IF NOT EXISTS idx_pieces_owner ON pieces (owner);
`;
