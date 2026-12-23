import { Client } from "pg";
import type { Check } from "../../../shared/src/types.ts";
import { CHECKS } from "../../../shared/src/constants.ts";

export interface SqlExecution {
  command: string;
  columns: string[];
  rows: Record<string, unknown>[];
  rowCount: number;
}

export interface SqlOps {
  /** Resolves when Postgres on this public port accepts a `SELECT 1`, or rejects after timeoutMs. */
  waitReady(port: number, timeoutMs: number): Promise<void>;
  query<T extends Record<string, unknown> = Record<string, unknown>>(port: number, sql: string, params?: unknown[], timeoutMs?: number): Promise<T[]>;
  /** Runs one statement and returns columns, rows and the command tag. */
  run(port: number, sql: string, timeoutMs: number): Promise<SqlExecution>;
}

export interface PgOpsOptions {
  host: string;
  user: string;
  password: string;
  database: string;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function createPgOps(options: PgOpsOptions): SqlOps {
  const client = (port: number, timeoutMs?: number) =>
    new Client({
      host: options.host,
      port,
      user: options.user,
      password: options.password,
      database: options.database,
      connectionTimeoutMillis: Math.min(Math.max(timeoutMs ?? 5000, 500), 15_000),
      query_timeout: timeoutMs ?? 15_000,
    });

  return {
    async waitReady(port: number, timeoutMs: number): Promise<void> {
      const deadline = Date.now() + timeoutMs;
      let last = "";
      for (;;) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw new Error(`Postgres on ${options.host}:${port} did not accept queries within ${timeoutMs} ms (${last})`);
        const c = client(port, Math.min(remaining, 5000));
        try {
          await c.connect();
          await c.query("SELECT 1");
          await c.end().catch(() => {});
          return;
        } catch (e) {
          last = (e as Error).message;
          await c.end().catch(() => {});
          if (Date.now() >= deadline) throw new Error(`Postgres on ${options.host}:${port} did not accept queries within ${timeoutMs} ms (${last})`);
          await sleep(120);
        }
      }
    },
    async query<T extends Record<string, unknown>>(port: number, sql: string, params: unknown[] = [], timeoutMs?: number): Promise<T[]> {
      const c = client(port, timeoutMs);
      try {
        await c.connect();
        const res = await c.query(sql, params as never[]);
        return res.rows as T[];
      } finally {
        await c.end().catch(() => {});
      }
    },
    async run(port: number, sql: string, timeoutMs: number): Promise<SqlExecution> {
      const c = client(port, timeoutMs);
      try {
        await c.connect();
        const res = await c.query(sql);
        return {
          command: res.command ?? "",
          columns: (res.fields ?? []).map((f) => f.name),
          rows: res.rows as Record<string, unknown>[],
          rowCount: res.rowCount ?? res.rows.length,
        };
      } finally {
        await c.end().catch(() => {});
      }
    },
  };
}

export const FACTS_SQL = `
SELECT
  extract(epoch from pg_postmaster_start_time())::bigint::text AS epoch,
  to_char(pg_postmaster_start_time() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS started,
  COALESCE((SELECT SUM(balance) FROM accounts), 0)::bigint::text AS total,
  (SELECT COUNT(*) FROM accounts)::int AS accounts,
  (SELECT COUNT(*) FROM transfers)::text AS transfers,
  (SELECT COUNT(*) FROM events)::text AS events,
  COALESCE((SELECT MAX(id) FROM transfers), 0)::text AS max_transfer_id,
  (SELECT COUNT(*) FROM transfers t LEFT JOIN events e ON e.transfer_id = t.id WHERE e.id IS NULL)::text AS orphans
`;

export type DbFacts = {
  epoch: string;
  started: string;
  total: string;
  accounts: number;
  transfers: string;
  events: string;
  max_transfer_id: string;
  orphans: string;
};

/** Machine-local Postgres settings used to verify which machine a port actually reaches. */
export async function readMarker(sql: SqlOps, port: number): Promise<string> {
  const [row] = await sql.query<{ marker: string | null }>(port, "SELECT COALESCE(current_setting('offshoot.marker', true), '') AS marker");
  return row?.marker ?? "";
}

export async function setMarker(sql: SqlOps, port: number, token: string): Promise<void> {
  if (!/^[0-9a-f]{8,64}$/.test(token)) throw new Error("marker token must be lowercase hex");
  await sql.query(port, `ALTER SYSTEM SET offshoot.marker = '${token}'`);
  await sql.query(port, "SELECT pg_reload_conf()");
  const deadline = Date.now() + 3000;
  for (;;) {
    if ((await readMarker(sql, port)) === token) return;
    if (Date.now() >= deadline) throw new Error(`machine marker did not take effect on port ${port}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

export async function waitMarker(sql: SqlOps, port: number, token: string, timeoutMs = 3000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  let last = "";
  for (;;) {
    try {
      last = await readMarker(sql, port);
      if (last === token) return last;
    } catch {
      last = "";
    }
    if (Date.now() >= deadline) return last;
    await new Promise((r) => setTimeout(r, 100));
  }
}

export async function readStartTime(sql: SqlOps, port: number): Promise<{ epoch: string; started: string }> {
  const rows = await sql.query<{ epoch: string; started: string }>(
    port,
    `SELECT extract(epoch from pg_postmaster_start_time())::bigint::text AS epoch,
            to_char(pg_postmaster_start_time() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS started`,
  );
  const row = rows[0];
  if (!row) throw new Error("no start time returned from Postgres");
  return row;
}

export async function readFacts(sql: SqlOps, port: number): Promise<DbFacts> {
  const rows = await sql.query<DbFacts>(port, FACTS_SQL);
  const row = rows[0];
  if (!row) throw new Error("no facts returned from Postgres");
  return row;
}

export function formatInt(value: string | number | bigint): string {
  const s = String(value);
  if (!/^-?\d+$/.test(s)) return s;
  return s.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

export interface BuildChecksInput {
  target: DbFacts;
  writer: DbFacts | null;
  expectedTotal: string;
  /** Branch: the parent's pg_postmaster_start_time() immediately before capture. Writer: the provisioning-time start (history only). */
  referenceStartedAt: string;
  referenceStartedText?: string;
  referenceAvailable?: boolean;
  isWriter: boolean;
  /** Present when the branch probe table exists: whether the writer also has it. (Demo only; not used as the divergence proof.) */
  probe?: { onBranch: boolean; onWriter: boolean };
}

export function buildChecks(input: BuildChecksInput): Check[] {
  const { target, writer, expectedTotal, referenceStartedAt, isWriter } = input;
  const checks: Check[] = [];

  checks.push({
    id: CHECKS.ledgerTotal,
    label: "Ledger total holds",
    expected: formatInt(expectedTotal),
    actual: formatInt(target.total),
    pass: target.total === expectedTotal,
    note: "SUM(accounts.balance) equals the seeded ledger total",
  });

  const paired = target.orphans === "0" && BigInt(target.events) >= BigInt(target.transfers);
  checks.push({
    id: CHECKS.pairedRows,
    label: "Transfers and events paired",
    expected: "0 unmatched transfers",
    actual: `${target.orphans} unmatched`,
    pass: paired,
    note: `${formatInt(target.transfers)} transfers, ${formatInt(target.events)} events`,
  });

  if (isWriter) {
    checks.push({
      id: CHECKS.restartHistory,
      label: "Postgres unchanged since provisioning",
      expected: input.referenceStartedText ?? referenceStartedAt ?? "unknown",
      actual: target.started,
      pass: !!referenceStartedAt && target.epoch === referenceStartedAt,
      note: "history only — fork continuity is measured against the parent at capture",
    });
  } else {
    const available = input.referenceAvailable !== false && !!referenceStartedAt;
    checks.push({
      id: CHECKS.noRestart,
      label: "Postgres never restarted",
      expected: available ? (input.referenceStartedText ?? referenceStartedAt) : "unknown — no capture reference",
      actual: target.started,
      pass: available && target.epoch === referenceStartedAt,
      note: available
        ? "pg_postmaster_start_time() equals the parent's start immediately before capture"
        : "no capture reference was recorded for this fork (legacy); continuity is unknown",
    });
  }

  if (!isWriter) {
    let pass = false;
    let note = "writer facts unavailable";
    let expected = "writer facts unavailable";
    if (writer) {
      try {
        const ahead = BigInt(writer.max_transfer_id) - BigInt(target.max_transfer_id);
        pass = ahead >= 0n;
        expected = `<= writer max ${formatInt(writer.max_transfer_id)}`;
        note = ahead > 0n ? `writer is ${formatInt(ahead)} transfers ahead (writes after capture are absent)` : "writer has not advanced yet";
      } catch {
        pass = false;
        note = "could not compare transfer boundaries";
      }
    }
    checks.push({
      id: CHECKS.pointInTime,
      label: "Branch is point-in-time",
      expected,
      actual: `branch max ${formatInt(target.max_transfer_id)}`,
      pass,
      note,
    });
  }

  if (input.probe?.onBranch) {
    checks.push({
      id: CHECKS.probe,
      label: "Branch writes stay on the branch",
      expected: "branch_probe absent on writer",
      actual: input.probe.onWriter ? "present on writer" : "absent on writer",
      pass: !input.probe.onWriter,
      note: "a table created on the branch is visible only there",
    });
  }

  return checks;
}
