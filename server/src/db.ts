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
  parent_pg_started_at TEXT,
  parent_pg_started_text TEXT,
  parent_pg_started_after TEXT,
  parent_pg_started_after_text TEXT,
  parent_max_transfer_id TEXT,
  witness_pre_token TEXT,
  witness_post_token TEXT,
  witness_branch_token TEXT,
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

CREATE TABLE IF NOT EXISTS pending_releases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  reason TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(kind, resource_id)
);
`;

const MACHINE_COLUMNS: Array<[string, string]> = [
  ["parent_pg_started_at", "TEXT"],
  ["parent_pg_started_text", "TEXT"],
  ["parent_pg_started_after", "TEXT"],
  ["parent_pg_started_after_text", "TEXT"],
  ["parent_max_transfer_id", "TEXT"],
  ["witness_pre_token", "TEXT"],
  ["witness_post_token", "TEXT"],
  ["witness_branch_token", "TEXT"],
];

/** Idempotent column additions for databases created by earlier builds. */
function migrate(db: DatabaseSync): void {
  const have = new Set((db.prepare("PRAGMA table_info(machines)").all() as Array<{ name: string }>).map((r) => r.name));
  for (const [name, type] of MACHINE_COLUMNS) {
    if (!have.has(name)) db.exec(`ALTER TABLE machines ADD COLUMN ${name} ${type}`);
  }
}

export function openDb(path: string): DatabaseSync {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(SCHEMA);
  migrate(db);
  return db;
}
