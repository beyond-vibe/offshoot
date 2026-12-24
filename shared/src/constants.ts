export const PRODUCT_NAME = "Offshoot";

export const POSTGRES_IMAGE = "docker.io/library/postgres:17";
export const PG_DB = "appdb";
export const PG_USER = "postgres";
export const PGDATA_MOUNT = "/var/lib/postgresql/data";
export const PGDATA = "/var/lib/postgresql/data/pgdata";
export const PG_PORT = 5432;

export const NETWORK_PRIMARY = "offshoot-primary";
export const NETWORK_BRANCHES = "offshoot-branches";
export const SECRET_STORE_NAME = "offshoot-pg";
export const SECRET_PASSWORD_NAME = "POSTGRES_PASSWORD";
export const PRIMARY_MACHINE_NAME = "offshoot-primary";
export const RESOURCE_LABEL = { offshoot: "1" } as const;
export const MAX_BRANCHES = 6;

export const DEFAULT_BRANCH_LABEL = "branch";

export const TIMING_KEYS = ["captureMs", "copyMs", "createMs", "readyMs", "totalMs"] as const;

export const CHECKS = {
  ledgerTotal: "ledger-total",
  pairedRows: "paired-rows",
  noRestart: "no-restart",
  restartHistory: "restart-history",
  pointInTime: "point-in-time",
  witnessPre: "witness-pre",
  witnessPost: "witness-post",
  branchToken: "branch-token",
  divergenceWitness: "divergence-witness",
  primaryFailures: "primary-failures",
} as const;

export const PRESET_RISKY_MIGRATION =
  "UPDATE events SET payload = payload || '{\"region\":\"us\"}'::jsonb WHERE id % 100 = 0";
export const PRESET_TRY_WRITE =
  'WITH t AS (INSERT INTO transfers (from_id, to_id, amount) VALUES (1, 2, 10) RETURNING id) INSERT INTO events (transfer_id, payload) SELECT id, \'{"note":"branch write"}\'::jsonb FROM t RETURNING id, transfer_id';
export const PRESET_BRANCH_PROBE = "CREATE TABLE branch_probe (id int PRIMARY KEY, note text)";
export const PRESET_INVARIANT =
  "SELECT SUM(balance)::bigint AS ledger_total, COUNT(*)::int AS accounts FROM accounts";

export const SQL_PRESETS = [
  { id: "risky", label: "Risky migration", sql: PRESET_RISKY_MIGRATION },
  { id: "write", label: "Try a write", sql: PRESET_TRY_WRITE },
  { id: "probe", label: "Branch-only table", sql: PRESET_BRANCH_PROBE },
  { id: "invariant", label: "Invariant check", sql: PRESET_INVARIANT },
] as const;

/** Public repository URL (created by the founder before submission; verified in the access check). */
export const REPO_URL = "https://github.com/beyond-vibe/offshoot";
