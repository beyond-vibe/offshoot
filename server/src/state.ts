import type { DatabaseSync } from "node:sqlite";
import type { MachineKind, MachineStatus, Timings } from "../../shared/src/types.ts";

export interface MachineRecord {
  id: string;
  kind: MachineKind;
  name: string;
  label: string | null;
  parentId: string | null;
  originPointId: string | null;
  machineId: string | null;
  bootDiskId: string | null;
  dataDiskId: string | null;
  networkId: string | null;
  portId: string | null;
  port: number | null;
  address: string | null;
  status: MachineStatus;
  isWriter: boolean;
  timings: Timings | null;
  error: string | null;
  createdAt: string;
  readyAt: string | null;
  hibernatedAt: string | null;
  promotedAt: string | null;
  parentPgStartedAt: string | null;
  parentPgStartedText: string | null;
  parentPgStartedAfter: string | null;
  parentPgStartedAfterText: string | null;
  parentMaxTransferId: string | null;
  witnessPreToken: string | null;
  witnessPostToken: string | null;
  witnessBranchToken: string | null;
}

export type NewMachine = Omit<MachineRecord, "label" | "parentId" | "originPointId" | "machineId" | "bootDiskId" | "dataDiskId" | "networkId" | "portId" | "port" | "address" | "status" | "isWriter" | "timings" | "error" | "readyAt" | "hibernatedAt" | "promotedAt" | "parentPgStartedAt" | "parentPgStartedText" | "parentPgStartedAfter" | "parentPgStartedAfterText" | "parentMaxTransferId" | "witnessPreToken" | "witnessPostToken" | "witnessBranchToken"> & {
  label?: string | null;
  parentId?: string | null;
  originPointId?: string | null;
  machineId?: string | null;
  bootDiskId?: string | null;
  dataDiskId?: string | null;
  networkId?: string | null;
  portId?: string | null;
  port?: number | null;
  address?: string | null;
  status?: MachineStatus;
  isWriter?: boolean;
  timings?: Timings | null;
  error?: string | null;
  readyAt?: string | null;
  hibernatedAt?: string | null;
  promotedAt?: string | null;
  parentPgStartedAt?: string | null;
  parentPgStartedText?: string | null;
  parentPgStartedAfter?: string | null;
  parentPgStartedAfterText?: string | null;
  parentMaxTransferId?: string | null;
  witnessPreToken?: string | null;
  witnessPostToken?: string | null;
  witnessBranchToken?: string | null;
};

export type MachinePatch = Partial<Omit<MachineRecord, "id" | "kind" | "createdAt">>;

export interface EventRecord {
  id: number;
  at: string;
  machineId: string | null;
  kind: string;
  data: unknown;
}

export type ReleaseKind = "machine" | "port" | "disk" | "point";

export interface PendingReleaseRecord {
  id: number;
  kind: ReleaseKind;
  resourceId: string;
  reason: string | null;
  lastError: string | null;
  createdAt: string;
}

export interface SqlRunRecord {
  id: number;
  machineId: string;
  sql: string;
  at: string;
  durationMs: number | null;
  rowCount: number | null;
  ok: boolean;
  error: string | null;
}

const COLUMNS: Record<keyof MachineRecord, string> = {
  id: "id",
  kind: "kind",
  name: "name",
  label: "label",
  parentId: "parent_id",
  originPointId: "origin_point_id",
  machineId: "machine_id",
  bootDiskId: "boot_disk_id",
  dataDiskId: "data_disk_id",
  networkId: "network_id",
  portId: "port_id",
  port: "port",
  address: "address",
  status: "status",
  isWriter: "is_writer",
  timings: "timings_json",
  error: "error",
  createdAt: "created_at",
  readyAt: "ready_at",
  hibernatedAt: "hibernated_at",
  promotedAt: "promoted_at",
  parentPgStartedAt: "parent_pg_started_at",
  parentPgStartedText: "parent_pg_started_text",
  parentPgStartedAfter: "parent_pg_started_after",
  parentPgStartedAfterText: "parent_pg_started_after_text",
  parentMaxTransferId: "parent_max_transfer_id",
  witnessPreToken: "witness_pre_token",
  witnessPostToken: "witness_post_token",
  witnessBranchToken: "witness_branch_token",
};

type Row = Record<string, unknown>;

function toRecord(row: Row): MachineRecord {
  let timings: Timings | null = null;
  if (typeof row.timings_json === "string" && row.timings_json) {
    try {
      timings = JSON.parse(row.timings_json) as Timings;
    } catch {
      timings = null;
    }
  }
  return {
    id: String(row.id),
    kind: row.kind as MachineKind,
    name: String(row.name),
    label: row.label === null || row.label === undefined ? null : String(row.label),
    parentId: row.parent_id === null || row.parent_id === undefined ? null : String(row.parent_id),
    originPointId: row.origin_point_id === null || row.origin_point_id === undefined ? null : String(row.origin_point_id),
    machineId: row.machine_id === null || row.machine_id === undefined ? null : String(row.machine_id),
    bootDiskId: row.boot_disk_id === null || row.boot_disk_id === undefined ? null : String(row.boot_disk_id),
    dataDiskId: row.data_disk_id === null || row.data_disk_id === undefined ? null : String(row.data_disk_id),
    networkId: row.network_id === null || row.network_id === undefined ? null : String(row.network_id),
    portId: row.port_id === null || row.port_id === undefined ? null : String(row.port_id),
    port: row.port === null || row.port === undefined ? null : Number(row.port),
    address: row.address === null || row.address === undefined ? null : String(row.address),
    status: row.status as MachineStatus,
    isWriter: Number(row.is_writer) === 1,
    timings,
    error: row.error === null || row.error === undefined ? null : String(row.error),
    createdAt: String(row.created_at),
    readyAt: row.ready_at === null || row.ready_at === undefined ? null : String(row.ready_at),
    hibernatedAt: row.hibernated_at === null || row.hibernated_at === undefined ? null : String(row.hibernated_at),
    promotedAt: row.promoted_at === null || row.promoted_at === undefined ? null : String(row.promoted_at),
    parentPgStartedAt: row.parent_pg_started_at === null || row.parent_pg_started_at === undefined ? null : String(row.parent_pg_started_at),
    parentPgStartedText: row.parent_pg_started_text === null || row.parent_pg_started_text === undefined ? null : String(row.parent_pg_started_text),
    parentPgStartedAfter: row.parent_pg_started_after === null || row.parent_pg_started_after === undefined ? null : String(row.parent_pg_started_after),
    parentPgStartedAfterText: row.parent_pg_started_after_text === null || row.parent_pg_started_after_text === undefined ? null : String(row.parent_pg_started_after_text),
    parentMaxTransferId: row.parent_max_transfer_id === null || row.parent_max_transfer_id === undefined ? null : String(row.parent_max_transfer_id),
    witnessPreToken: row.witness_pre_token === null || row.witness_pre_token === undefined ? null : String(row.witness_pre_token),
    witnessPostToken: row.witness_post_token === null || row.witness_post_token === undefined ? null : String(row.witness_post_token),
    witnessBranchToken: row.witness_branch_token === null || row.witness_branch_token === undefined ? null : String(row.witness_branch_token),
  };
}

function toDbValue(key: keyof MachineRecord, value: unknown): string | number | null {
  if (value === null || value === undefined) return null;
  if (key === "isWriter") return value ? 1 : 0;
  if (key === "timings") return JSON.stringify(value);
  if (key === "port") return Number(value);
  return String(value);
}

export class State {
  constructor(private readonly db: DatabaseSync) {}

  getSetting(key: string): string | undefined {
    const row = this.db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as Row | undefined;
    return row ? String(row.value) : undefined;
  }

  setSetting(key: string, value: string): void {
    this.db.prepare("INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
  }

  deleteSetting(key: string): void {
    this.db.prepare("DELETE FROM settings WHERE key = ?").run(key);
  }

  allSettings(): Record<string, string> {
    const rows = this.db.prepare("SELECT key, value FROM settings ORDER BY key").all() as Row[];
    return Object.fromEntries(rows.map((r) => [String(r.key), String(r.value)]));
  }

  insertMachine(input: NewMachine): MachineRecord {
    const record: MachineRecord = {
      id: input.id,
      kind: input.kind,
      name: input.name,
      label: input.label ?? null,
      parentId: input.parentId ?? null,
      originPointId: input.originPointId ?? null,
      machineId: input.machineId ?? null,
      bootDiskId: input.bootDiskId ?? null,
      dataDiskId: input.dataDiskId ?? null,
      networkId: input.networkId ?? null,
      portId: input.portId ?? null,
      port: input.port ?? null,
      address: input.address ?? null,
      status: input.status ?? "creating",
      isWriter: input.isWriter ?? false,
      timings: input.timings ?? null,
      error: input.error ?? null,
      createdAt: input.createdAt,
      readyAt: input.readyAt ?? null,
      hibernatedAt: input.hibernatedAt ?? null,
      promotedAt: input.promotedAt ?? null,
      parentPgStartedAt: input.parentPgStartedAt ?? null,
      parentPgStartedText: input.parentPgStartedText ?? null,
      parentPgStartedAfter: input.parentPgStartedAfter ?? null,
      parentPgStartedAfterText: input.parentPgStartedAfterText ?? null,
      parentMaxTransferId: input.parentMaxTransferId ?? null,
      witnessPreToken: input.witnessPreToken ?? null,
      witnessPostToken: input.witnessPostToken ?? null,
      witnessBranchToken: input.witnessBranchToken ?? null,
    };
    const cols = Object.keys(COLUMNS) as Array<keyof MachineRecord>;
    const stmt = this.db.prepare(
      `INSERT INTO machines (${cols.map((c) => COLUMNS[c]).join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`,
    );
    stmt.run(...cols.map((c) => toDbValue(c, record[c])));
    return record;
  }

  updateMachine(id: string, patch: MachinePatch): MachineRecord | undefined {
    const keys = (Object.keys(patch) as Array<keyof MachinePatch>).filter((k) => patch[k] !== undefined);
    if (keys.length > 0) {
      const sets = keys.map((k) => `${COLUMNS[k as keyof MachineRecord]} = ?`).join(", ");
      const values = keys.map((k) => toDbValue(k as keyof MachineRecord, patch[k as keyof MachinePatch]));
      this.db.prepare(`UPDATE machines SET ${sets} WHERE id = ?`).run(...values, id);
    }
    return this.getMachine(id);
  }

  getMachine(id: string): MachineRecord | undefined {
    const row = this.db.prepare("SELECT * FROM machines WHERE id = ?").get(id) as Row | undefined;
    return row ? toRecord(row) : undefined;
  }

  listMachines(): MachineRecord[] {
    return (this.db.prepare("SELECT * FROM machines ORDER BY created_at ASC, id ASC").all() as Row[]).map(toRecord);
  }

  getWriter(): MachineRecord | undefined {
    const row = this.db.prepare("SELECT * FROM machines WHERE is_writer = 1 LIMIT 1").get() as Row | undefined;
    return row ? toRecord(row) : undefined;
  }

  transaction<T>(fn: () => T): T {
    this.db.prepare("BEGIN").run();
    try {
      const out = fn();
      this.db.prepare("COMMIT").run();
      return out;
    } catch (e) {
      this.db.prepare("ROLLBACK").run();
      throw e;
    }
  }

  private writeFlag(id: string): void {
    this.db.prepare("UPDATE machines SET is_writer = 0").run();
    this.db.prepare("UPDATE machines SET is_writer = 1 WHERE id = ?").run(id);
  }

  setWriter(id: string): void {
    const target = this.getMachine(id);
    if (!target) throw new Error(`no machine ${id}`);
    this.transaction(() => this.writeFlag(id));
  }

  /** Atomically records a completed promotion: old writer's new own port, target as writer, settings. */
  commitPromotion(input: {
    targetId: string;
    oldWriterId: string;
    freshPort: { id: string; port: number; address: string };
    promotedAt: string;
  }): void {
    const target = this.getMachine(input.targetId);
    const old = this.getMachine(input.oldWriterId);
    if (!target || !old) throw new Error("commitPromotion: machine row missing");
    this.transaction(() => {
      this.db
        .prepare("UPDATE machines SET is_writer = 0, port_id = ?, port = ?, address = ? WHERE id = ?")
        .run(input.freshPort.id, input.freshPort.port, input.freshPort.address, input.oldWriterId);
      this.db.prepare("UPDATE machines SET is_writer = 0").run();
      this.db.prepare("UPDATE machines SET is_writer = 1, status = 'running', promoted_at = ?, error = NULL WHERE id = ?").run(input.promotedAt, input.targetId);
      this.setSetting("writer_machine_id", input.targetId);
      this.deleteSetting("promote_intent");
      this.deleteSetting("writer_blocked");
      this.setSetting("writer_verified_at", new Date().toISOString());
    });
  }

  deleteMachine(id: string): void {
    this.db.prepare("DELETE FROM machines WHERE id = ?").run(id);
  }

  addEvent(input: { machineId?: string | null; kind: string; data?: unknown }): EventRecord {
    const at = new Date().toISOString();
    const data = input.data === undefined ? null : JSON.stringify(input.data);
    const res = this.db
      .prepare("INSERT INTO events(at, machine_id, kind, data_json) VALUES (?, ?, ?, ?)")
      .run(at, input.machineId ?? null, input.kind, data);
    return {
      id: Number(res.lastInsertRowid),
      at,
      machineId: input.machineId ?? null,
      kind: input.kind,
      data: input.data ?? null,
    };
  }

  listEvents(options: { machineId?: string; limit?: number } = {}): EventRecord[] {
    const limit = Math.max(1, Math.min(options.limit ?? 50, 500));
    const rows = options.machineId
      ? (this.db.prepare("SELECT * FROM events WHERE machine_id = ? ORDER BY id DESC LIMIT ?").all(options.machineId, limit) as Row[])
      : (this.db.prepare("SELECT * FROM events ORDER BY id DESC LIMIT ?").all(limit) as Row[]);
    return rows
      .map((row) => {
        let data: unknown = null;
        if (typeof row.data_json === "string" && row.data_json) {
          try {
            data = JSON.parse(row.data_json);
          } catch {
            data = row.data_json;
          }
        }
        return {
          id: Number(row.id),
          at: String(row.at),
          machineId: row.machine_id === null || row.machine_id === undefined ? null : String(row.machine_id),
          kind: String(row.kind),
          data,
        };
      })
      .reverse();
  }

  listPendingReleases(): PendingReleaseRecord[] {
    const rows = this.db.prepare("SELECT * FROM pending_releases ORDER BY id ASC").all() as Row[];
    return rows.map((row) => ({
      id: Number(row.id),
      kind: String(row.kind) as ReleaseKind,
      resourceId: String(row.resource_id),
      reason: row.reason === null || row.reason === undefined ? null : String(row.reason),
      lastError: row.last_error === null || row.last_error === undefined ? null : String(row.last_error),
      createdAt: String(row.created_at),
    }));
  }

  getPendingRelease(kind: ReleaseKind, resourceId: string): PendingReleaseRecord | undefined {
    const row = this.db.prepare("SELECT * FROM pending_releases WHERE kind = ? AND resource_id = ?").get(kind, resourceId) as Row | undefined;
    return row ? this.toPendingRelease(row) : undefined;
  }

  private toPendingRelease(row: Row): PendingReleaseRecord {
    return {
      id: Number(row.id),
      kind: String(row.kind) as ReleaseKind,
      resourceId: String(row.resource_id),
      reason: row.reason === null || row.reason === undefined ? null : String(row.reason),
      lastError: row.last_error === null || row.last_error === undefined ? null : String(row.last_error),
      createdAt: String(row.created_at),
    };
  }

  upsertPendingRelease(input: { kind: ReleaseKind; resourceId: string; reason?: string | null; lastError: string }): void {
    const at = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO pending_releases(kind, resource_id, reason, last_error, created_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(kind, resource_id) DO UPDATE SET reason = excluded.reason, last_error = excluded.last_error`,
      )
      .run(input.kind, input.resourceId, input.reason ?? null, input.lastError, at);
  }

  removePendingRelease(kind: ReleaseKind, resourceId: string): void {
    this.db.prepare("DELETE FROM pending_releases WHERE kind = ? AND resource_id = ?").run(kind, resourceId);
  }

  addSqlRun(input: { machineId: string; sql: string; durationMs: number | null; rowCount: number | null; ok: boolean; error?: string | null }): SqlRunRecord {
    const at = new Date().toISOString();
    const res = this.db
      .prepare("INSERT INTO sql_runs(machine_id, sql, at, duration_ms, row_count, ok, error) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(input.machineId, input.sql, at, input.durationMs, input.rowCount, input.ok ? 1 : 0, input.error ?? null);
    return {
      id: Number(res.lastInsertRowid),
      machineId: input.machineId,
      sql: input.sql,
      at,
      durationMs: input.durationMs,
      rowCount: input.rowCount,
      ok: input.ok,
      error: input.error ?? null,
    };
  }

  listSqlRuns(machineId: string, limit = 20): SqlRunRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM sql_runs WHERE machine_id = ? ORDER BY id DESC LIMIT ?")
      .all(machineId, Math.max(1, Math.min(limit, 100))) as Row[];
    return rows.reverse().map((row) => ({
      id: Number(row.id),
      machineId: String(row.machine_id),
      sql: String(row.sql),
      at: String(row.at),
      durationMs: row.duration_ms === null || row.duration_ms === undefined ? null : Number(row.duration_ms),
      rowCount: row.row_count === null || row.row_count === undefined ? null : Number(row.row_count),
      ok: Number(row.ok) === 1,
      error: row.error === null || row.error === undefined ? null : String(row.error),
    }));
  }

  close(): void {
    this.db.close();
  }
}
