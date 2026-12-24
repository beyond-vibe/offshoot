BEGIN;
TRUNCATE events, transfers, accounts, offshoot_marker RESTART IDENTITY;
INSERT INTO accounts (id, balance)
SELECT g, 100000 FROM generate_series(1, 20000) g;
INSERT INTO transfers (from_id, to_id, amount, created_at)
SELECT
  1 + (g % 20000),
  1 + ((g * 7 + 13) % 20000),
  1 + (g % 50),
  timestamptz '2026-12-01 00:00:00+00' + (g || ' milliseconds')::interval
FROM generate_series(1, {{COUNT}}) g;
INSERT INTO events (transfer_id, payload, created_at)
SELECT
  id,
  jsonb_build_object('k', substr(md5(id::text), 1, 12), 'n', id, 'v', repeat('x', 64), 'note', 'offshoot-fixture'),
  created_at
FROM transfers;
COMMIT;
ANALYZE accounts;
ANALYZE transfers;
ANALYZE events;
ANALYZE offshoot_marker;
