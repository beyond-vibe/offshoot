import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS machines (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('primary','branch')),
  name TEXT NOT NULL UNIQUE,
  label TEXT,
  parent_id TEXT REFERENCES machines(id),
  origin_point_id TEXT,
  machine_id TEXT,
  boot_disk_id TEXT,
  data_disk_id TEXT,
  network_id TEXT,
  port_id TEXT,
  port INTEGER,
  address TEXT,
  status TEXT NOT NULL CHECK (status IN ('creating','running','hibernated','promoting','failed','deleting')),
  is_writer INTEGER NOT NULL DEFAULT 0,
  timings_json TEXT,
  error TEXT,
  created_at TEXT NOT NULL,
  ready_at TEXT,
  hibernated_at TEXT,
  promoted_at TEXT,
  CHECK (is_writer IN (0,1))
);
CREATE INDEX IF NOT EXISTS machines_parent_idx ON machines(parent_id);

CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  machine_id TEXT,
  kind TEXT NOT NULL,
  data_json TEXT
);
CREATE INDEX IF NOT EXISTS events_machine_idx ON events(machine_id, id);

CREATE TABLE IF NOT EXISTS sql_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  machine_id TEXT NOT NULL,
  sql TEXT NOT NULL,
  at TEXT NOT NULL,
  duration_ms INTEGER,
  row_count INTEGER,
  ok INTEGER NOT NULL,
  error TEXT
);
CREATE INDEX IF NOT EXISTS sql_runs_machine_idx ON sql_runs(machine_id, id);
`;

export function openDb(path: string): DatabaseSync {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(SCHEMA);
  return db;
}
