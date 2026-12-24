CREATE TABLE IF NOT EXISTS accounts (
  id int PRIMARY KEY,
  balance bigint NOT NULL
);
CREATE TABLE IF NOT EXISTS transfers (
  id bigserial PRIMARY KEY,
  from_id int NOT NULL,
  to_id int NOT NULL,
  amount bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS transfers_created_at_idx ON transfers (created_at);
CREATE TABLE IF NOT EXISTS events (
  id bigserial PRIMARY KEY,
  transfer_id bigint NOT NULL,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS events_transfer_id_idx ON events (transfer_id);
CREATE TABLE IF NOT EXISTS offshoot_marker (
  id bigserial PRIMARY KEY,
  token text NOT NULL UNIQUE,
  kind text NOT NULL CHECK (kind IN ('pre','post','branch')),
  marker_for text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
