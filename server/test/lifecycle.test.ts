import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.ts";
import { openDb } from "../src/db.ts";
import { State } from "../src/state.ts";
import { OffshootError } from "../src/errors.ts";
import { provisionPrimary } from "../src/virtax/provision.ts";
import {
  deleteBranch,
  forkBranch,
  hibernateBranch,
  promoteBranch,
  reconcile,
  resetBranch,
  runChecks,
  wakeBranch,
} from "../src/virtax/branches.ts";
import { FakeOps, fakeSql } from "./helpers/fake-ops.ts";
import type { DbFacts, SqlOps } from "../src/services/checks.ts";

const facts = (over: Partial<DbFacts> = {}): DbFacts => ({
  epoch: "1700000000",
  started: "2026-12-24T00:00:00Z",
  total: "1000000",
  accounts: 2,
  transfers: "20",
  events: "20",
  max_transfer_id: "20",
  orphans: "0",
  orphan_events: "0",
  duplicate_event_pairs: "0",
  ...over,
});

async function primed(opts: { env?: Record<string, string> } = {}) {
  const root = mkdtempSync(join(tmpdir(), "offshoot-life-"));
  const config = loadConfig({ OFFSHOOT_DATA_DIR: ".offshoot", ...opts.env }, root);
  const state = new State(openDb(":memory:"));
  const ops = new FakeOps();
  const sql = fakeSql({}, ops);
  const deps: { ops: FakeOps; state: State; config: ReturnType<typeof loadConfig>; sql: SqlOps } = { ops, state, config, sql };
  await provisionPrimary(deps);
  state.setSetting("expected_total", "1000000");
  state.setSetting("seed_max_transfer_id", "10");
  return { state, ops, sql, deps, config };
}

describe("hibernate and wake", () => {
  it("hibernates a running branch and wakes it back to accepting SQL", async () => {
    const { state, ops, sql, deps } = await primed();
    await forkBranch(deps, { id: "b-1111" });
    const slept = await hibernateBranch(deps, "b-1111");
    expect(slept.status).toBe("hibernated");
    expect(ops.machines.get(slept.machineId!)?.phase).toBe("hibernated");
    expect(state.listEvents({ machineId: "b-1111" }).map((e) => e.kind)).toContain("branch.hibernated");
    const waitedBefore = sql.waited.length;
    const woke = await wakeBranch(deps, "b-1111");
    expect(woke.status).toBe("running");
    expect(ops.machines.get(woke.machineId!)?.phase).toBe("running");
    expect(sql.waited.length).toBe(waitedBefore + 1);
    expect(state.listEvents({ machineId: "b-1111" }).map((e) => e.kind)).toContain("branch.woken");
  });

  it("refuses to hibernate the writer; refuses wake of a running branch as a no-op", async () => {
    const { deps, ops } = await primed();
    await expect(hibernateBranch(deps, "primary")).rejects.toMatchObject({ code: "primary-protected" });
    const b = await forkBranch(deps, { id: "b-2222" });
    const again = await wakeBranch(deps, b.id);
    expect(again.status).toBe("running");
    ops.hibernate = async () => {
      throw new OffshootError("virtax-wrong-phase", "cannot hibernate", 409);
    };
    await expect(hibernateBranch(deps, "b-2222")).rejects.toMatchObject({ code: "virtax-wrong-phase" });
  });
});

describe("promote", () => {
  it("points the stable writer port at the branch and gives the old writer its own new port", async () => {
    const { state, ops, sql, deps } = await primed();
    const branch = await forkBranch(deps, { id: "b-3333" });
    const writerPortId = state.getSetting("writer_port_id");
    const writerPortNumber = Number(state.getSetting("writer_port"));
    const res = await promoteBranch(deps, "b-3333");

    expect(res.writerId).toBe("b-3333");
    expect(res.machine.isWriter).toBe(true);
    expect(res.previousWriter.isWriter).toBe(false);
    expect(res.previousWriter.portId).not.toBe(writerPortId);
    expect(res.previousWriter.port).not.toBe(writerPortNumber);
    expect(state.getWriter()?.id).toBe("b-3333");
    expect(state.getSetting("writer_machine_id")).toBe("b-3333");
    expect(state.getSetting("writer_port_id")).toBe(writerPortId);
    expect(ops.calls).toContain(`pointPort:${writerPortId}->${branch.machineId}`);
    expect(ops.portTargets.get(writerPortId!)).toBe(branch.machineId);
    expect(sql.waited).toContain(branch.port);
    expect(state.listEvents({ machineId: "b-3333" }).map((e) => e.kind)).toContain("machine.promoted");

    // max branch count no longer counts the demoted primary as a branch; original primary cannot be hibernated or deleted
    await expect(hibernateBranch(deps, "primary")).rejects.toMatchObject({ code: "primary-protected" });
    await expect(deleteBranch(deps, "primary")).rejects.toMatchObject({ code: "primary-protected" });
    // writer branch cannot be promoted again or hibernated
    await expect(promoteBranch(deps, "b-3333")).rejects.toMatchObject({ code: "already-writer" });
    await expect(hibernateBranch(deps, "b-3333")).rejects.toMatchObject({ code: "writer-protected" });
  });

  it("rejects promoting a hibernated branch", async () => {
    const { deps } = await primed();
    await forkBranch(deps, { id: "b-4444" });
    await hibernateBranch(deps, "b-4444");
    await expect(promoteBranch(deps, "b-4444")).rejects.toMatchObject({ code: "wrong-state" });
  });

  it("compensates back to the old writer when the writer port does not answer", async () => {
    let failWriterPort: number | null = null;
    let failedOnce = false;
    let writerPortWaits = 0;
    const { state, ops, deps } = await primed();
    const base = fakeSql({}, ops);
    const sql: SqlOps & { waited: number[] } = {
      waited: base.waited,
      waitReady: async (port, _timeoutMs) => {
        base.waited.push(port);
        if (failWriterPort === port) {
          writerPortWaits++;
          // let the preflight pass; fail the verification after the stable port has been switched
          if (writerPortWaits === 2 && !failedOnce) {
            failedOnce = true;
            throw new Error("no answer through writer port");
          }
        }
      },
      query: base.query,
      run: base.run,
    };
    deps.sql = sql;
    await forkBranch(deps, { id: "b-5555" });
    const writerPortId = state.getSetting("writer_port_id")!;
    failWriterPort = Number(state.getSetting("writer_port"));
    const portsBefore = ops.ports.size;
    await expect(promoteBranch(deps, "b-5555")).rejects.toThrow();
    expect(state.getWriter()?.id).toBe("primary");
    expect(state.getSetting("writer_machine_id")).toBe("primary");
    expect(state.getMachine("b-5555")?.status).toBe("running");
    expect(ops.portTargets.get(writerPortId)).toBe(state.getMachine("primary")!.machineId);
    expect(ops.ports.size).toBe(portsBefore); // fresh port released
    const kinds = state.listEvents({ machineId: "b-5555" }).map((e) => e.kind);
    expect(kinds).toContain("promote.failed");
  });
});

describe("reset", () => {
  it("re-forks a leaf branch from its stored origin point with new resources", async () => {
    const { state, ops, deps } = await primed();
    const first = await forkBranch(deps, { id: "b-6666" });
    const origin = first.originPointId!;
    expect(ops.points.has(origin)).toBe(true);
    const second = await resetBranch(deps, "b-6666");
    expect(second.id).toBe("b-6666");
    expect(second.status).toBe("running");
    expect(second.originPointId).toBe(origin);
    expect(second.machineId).not.toBe(first.machineId);
    expect(second.port).not.toBe(first.port);
    expect(ops.points.has(origin)).toBe(true); // kept for retries and delete
    expect(ops.machines.has(first.machineId!)).toBe(false);
    expect(state.listEvents({ machineId: "b-6666" }).map((e) => e.kind)).toContain("branch.reset");
    expect(second.timings?.captureMs).toBe(0);
  });

  it("refuses to reset a branch that has children or is the writer", async () => {
    const { state, deps } = await primed();
    await forkBranch(deps, { id: "b-7777" });
    await forkBranch(deps, { id: "b-8888", parentId: "b-7777" });
    await expect(resetBranch(deps, "b-7777")).rejects.toMatchObject({ code: "has-children" });
    await deleteBranch(deps, "b-8888");
    const res = await resetBranch(deps, "b-7777");
    await promoteBranch(deps, "b-7777");
    expect(state.getWriter()?.id).toBe(res.id);
    await expect(resetBranch(deps, "b-7777")).rejects.toMatchObject({ code: "writer-protected" });
  });
});

describe("delete", () => {
  it("deletes a leaf branch and all its resources, keeping events", async () => {
    const { state, ops, deps } = await primed();
    const b = await forkBranch(deps, { id: "b-9999" });
    const point = b.originPointId!;
    await deleteBranch(deps, "b-9999");
    expect(state.getMachine("b-9999")).toBeUndefined();
    expect(ops.machines.has(b.machineId!)).toBe(false);
    expect(ops.ports.has(b.portId!)).toBe(false);
    expect(ops.points.has(point)).toBe(false);
    expect(state.listEvents({ machineId: "b-9999" }).map((e) => e.kind)).toContain("branch.deleted");
  });

  it("refuses to delete a parent with children or the writer", async () => {
    const { deps } = await primed();
    await forkBranch(deps, { id: "b-aaaa" });
    await forkBranch(deps, { id: "b-bbbb", parentId: "b-aaaa" });
    await expect(deleteBranch(deps, "b-aaaa")).rejects.toMatchObject({ code: "has-children" });
    await deleteBranch(deps, "b-bbbb");
    await promoteBranch(deps, "b-aaaa");
    await expect(deleteBranch(deps, "b-aaaa")).rejects.toMatchObject({ code: "writer-protected" });
  });
});

describe("reconcile and checks", () => {
  it("marks rows failed when their machine vanished, without deleting unknown resources", async () => {
    const { state, ops, deps } = await primed();
    const b = await forkBranch(deps, { id: "b-cccc" });
    ops.machines.delete(b.machineId!);
    const machinesBefore = ops.machines.size;
    const out = await reconcile(deps);
    expect(out.markedFailed).toBe(1);
    expect(state.getMachine("b-cccc")?.status).toBe("failed");
    expect(state.getMachine("b-cccc")?.error).toContain("reconcile.missing");
    expect(ops.machines.size).toBe(machinesBefore);
  });

  it("builds passing checks for a branch from facts on both ports", async () => {
    const portFacts = new Map<number, DbFacts>();
    const sql: SqlOps = {
      waitReady: async () => {},
      query: async <T extends Record<string, unknown>>(port: number, q: string): Promise<T[]> => {
        const f = portFacts.get(port);
        if (!f) throw new Error("no facts for port " + port);
        return [f] as unknown as T[];
      },
      run: async () => ({ command: "SELECT", columns: [], rows: [], rowCount: 0 }),
    };
    const { state, deps: baseDeps } = await primed();
    const b = await forkBranch(baseDeps, { id: "b-dddd" });
    // legacy branch without a captured parent boundary: falls back to the writer's boundary
    state.updateMachine(b.id, { parentMaxTransferId: null });
    portFacts.set(b.port!, facts({ max_transfer_id: "10", transfers: "10", events: "10", started: "2026-12-24T00:00:00Z" }));
    portFacts.set(state.getMachine("primary")!.port!, facts({ max_transfer_id: "25" }));
    const res = await runChecks({ ...baseDeps, sql }, "b-dddd");
    const byId = Object.fromEntries(res.checks.map((c) => [c.id, c]));
    expect(byId["ledger-total"]?.pass).toBe(true);
    expect(byId["paired-rows"]?.pass).toBe(true);
    expect(byId["no-restart"]?.pass).toBe(true);
    expect(byId["point-in-time"]?.pass).toBe(true);
    expect(byId["point-in-time"]?.note).toContain("15 transfers ahead");
  });

  it("compares a child of an edited branch with its parent's captured boundary, not the writer's", async () => {
    const factsByPort = new Map<number, DbFacts>();
    const maxByPort = new Map<number, string>();
    const { state, deps: base } = await primed();
    const core = base.sql;
    const sql: SqlOps = {
      waitReady: core.waitReady,
      run: core.run,
      query: async <T extends Record<string, unknown>>(port: number, q: string, params?: unknown[], timeoutMs?: number): Promise<T[]> => {
        if (q.startsWith("SELECT COALESCE(MAX(id), 0)::text AS max_transfer_id FROM transfers")) {
          return [{ max_transfer_id: maxByPort.get(port) ?? "10" }] as unknown as T[];
        }
        if (q.includes("orphan_events")) return [factsByPort.get(port)!] as unknown as T[];
        return core.query<T>(port, q, params, timeoutMs);
      },
    };
    const deps = { ...base, sql };
    // P forked from primary (max 10)
    const p = await forkBranch(deps, { id: "b-ed01" });
    expect(state.getMachine("b-ed01")?.parentMaxTransferId).toBe("10");
    // P is edited: it now has transfers up to 30 while the writer is still at 10
    factsByPort.set(p.port!, facts({ max_transfer_id: "30", transfers: "30", events: "30" }));
    maxByPort.set(p.port!, "30");
    maxByPort.set(state.getMachine("primary")!.port!, "10");
    const child = await forkBranch(deps, { id: "b-ed01c", parentId: "b-ed01" });
    expect(state.getMachine("b-ed01c")?.parentMaxTransferId).toBe("30");
    factsByPort.set(child.port!, facts({ max_transfer_id: "30", transfers: "30", events: "30" }));
    const res = await runChecks(deps, "b-ed01c");
    const pit = res.checks.find((c) => c.id === "point-in-time");
    expect(pit?.pass).toBe(true);
    expect(pit?.expected).toContain("parent max 30");
    expect(pit?.note).toContain("parent has not advanced yet");
    // a legacy row without the captured boundary still compares with the writer and fails when ahead
    state.updateMachine("b-ed01c", { parentMaxTransferId: null });
    const legacy = await runChecks(deps, "b-ed01c");
    expect(legacy.checks.find((c) => c.id === "point-in-time")?.pass).toBe(false);
  });

  it("fails the no-restart check when the branch start differs from its parent capture reference", async () => {
    const sql: SqlOps = {
      waitReady: async () => {},
      query: async <T extends Record<string, unknown>>(): Promise<T[]> =>
        [facts({ epoch: "1700000000", started: "2026-12-24T00:00:00Z" })] as unknown as T[],
      run: async () => ({ command: "SELECT", columns: [], rows: [], rowCount: 0 }),
    };
    const { state, deps: base } = await primed();
    const deps = { ...base, sql };
    await forkBranch(deps, { id: "b-eeee" });
    // the branch now reports a different Postgres start than the parent start recorded at capture
    state.updateMachine("b-eeee", { parentPgStartedAt: "1699999999", parentPgStartedText: "2026-12-23T23:59:59Z" });
    const res = await runChecks(deps, "b-eeee");
    const noRestart = res.checks.find((c) => c.id === "no-restart");
    expect(noRestart?.pass).toBe(false);
    expect(noRestart?.expected).toBe("2026-12-23T23:59:59Z");
    expect(noRestart?.actual).toBe("2026-12-24T00:00:00Z");
  });

  it("records the parent start before and after capture and verifies the branch against it", async () => {
    let calls = 0;
    const epochs = ["1700000500", "1700000500", "1700000500"];
    const sql: SqlOps = {
      waitReady: async () => {},
      query: async <T extends Record<string, unknown>>(port: number, q: string): Promise<T[]> => {
        if (q.includes("pg_postmaster_start_time") && !q.includes("SELECT 1")) {
          const epoch = epochs[Math.min(calls, epochs.length - 1)]!;
          calls++;
          return [{ epoch, started: epoch === "1700000500" ? "2026-12-24T00:08:20Z" : "2026-12-24T00:08:21Z" }] as unknown as T[];
        }
        return [facts({ epoch: "1700000000", started: "2026-12-24T00:00:00Z" })] as unknown as T[];
      },
      run: async () => ({ command: "SELECT", columns: [], rows: [], rowCount: 0 }),
    };
    const { state, deps } = await primed();
    const withSql = { ...deps, sql };
    const b = await forkBranch(withSql, { id: "b-1234" });
    const row = state.getMachine(b.id)!;
    expect(row.parentPgStartedAt).toBe("1700000500");
    expect(row.parentPgStartedText).toBe("2026-12-24T00:08:20Z");
    expect(row.parentPgStartedAfter).toBe("1700000500");
    expect(row.parentPgStartedAfterText).toBe("2026-12-24T00:08:20Z");
    // a parent restart during capture fails the fork and cleans up
    let n = 0;
    const badSql: SqlOps = {
      waitReady: async () => {},
      query: async <T extends Record<string, unknown>>(_port: number, q: string): Promise<T[]> => {
        if (q.includes("to_regclass")) return [{ present: false }] as unknown as T[];
        n++;
        const epoch = n <= 1 ? "1700000000" : "1700000001";
        return [{ epoch, started: epoch }] as unknown as T[];
      },
      run: async () => ({ command: "SELECT", columns: [], rows: [], rowCount: 0 }),
    };
    await expect(forkBranch({ ...deps, sql: badSql }, { id: "b-4321" })).rejects.toMatchObject({ code: "parent-restarted-during-capture" });
    expect(state.getMachine("b-4321")?.status).toBe("failed");
  });

  it("refuses checks on a hibernated branch and when not seeded", async () => {
    const { state, deps } = await primed();
    await forkBranch(deps, { id: "b-ffff" });
    await hibernateBranch(deps, "b-ffff");
    await expect(runChecks(deps, "b-ffff")).rejects.toMatchObject({ code: "not-running" });
    state.deleteSetting("expected_total");
    await wakeBranch(deps, "b-ffff");
    await expect(runChecks(deps, "b-ffff")).rejects.toMatchObject({ code: "not-seeded" });
  });
});

describe("writer identity, promotion intent and fencing (P0.2)", () => {
  it("setup rerun does not move the writer back to primary after a promotion", async () => {
    const { state, ops, deps } = await primed();
    await forkBranch(deps, { id: "b-7001" });
    await promoteBranch(deps, "b-7001");
    expect(state.getWriter()?.id).toBe("b-7001");
    const writerPortId = state.getSetting("writer_port_id")!;
    const before = ops.portTargets.get(writerPortId);
    await provisionPrimary(deps);
    expect(state.getWriter()?.id).toBe("b-7001");
    expect(state.getSetting("writer_machine_id")).toBe("b-7001");
    expect(ops.portTargets.get(writerPortId)).toBe(before);
    expect(state.getMachine("primary")?.isWriter).toBe(false);
  });

  it("blocks the writer and fences mutations when rollback after a failed switch fails", async () => {
    const { state, ops, deps } = await primed();
    await forkBranch(deps, { id: "b-7002" });
    const originalPoint = ops.pointPort.bind(ops);
    let switches = 0;
    ops.pointPort = async (portId, target) => {
      switches++;
      if (switches === 2) throw new Error("rollback switch failed");
      return originalPoint(portId, target);
    };
    // fail the verification after the first switch so the second switch is the rollback
    const base = deps.sql;
    const sql: SqlOps = {
      waitReady: base.waitReady,
      query: base.query,
      run: base.run,
    };
    const { promoteBranch: _p } = await import("../src/virtax/branches.ts");
    void _p;
    // force the stable port readback after the first switch to fail
    const origGetPort = ops.getPort.bind(ops);
    let portReads = 0;
    ops.getPort = async (portId) => {
      const p = await origGetPort(portId);
      if (portId === state.getSetting("writer_port_id")) {
        portReads++;
        if (portReads === 2) throw new Error("readback failed after switch");
      }
      return p;
    };
    await expect(promoteBranch({ ...deps, sql }, "b-7002")).rejects.toMatchObject({ code: "writer-blocked" });
    expect(state.getSetting("writer_blocked")).toContain("rollback failed");
    expect(state.getWriter()?.id).toBe("primary");
    await expect(forkBranch(deps, { id: "b-7003" })).rejects.toMatchObject({ code: "writer-blocked" });
    await expect(deleteBranch(deps, "b-7002")).rejects.toMatchObject({ code: "writer-blocked" });
    await expect(hibernateBranch(deps, "b-7002")).rejects.toMatchObject({ code: "writer-blocked" });
    await expect(wakeBranch(deps, "b-7002")).rejects.toMatchObject({ code: "writer-blocked" });
    await expect(promoteBranch(deps, "b-7002")).rejects.toMatchObject({ code: "writer-blocked" });
  });

  it("reconcile blocks a mismatched stable writer port, then clears the block when it matches again", async () => {
    const { state, ops, deps } = await primed();
    const writerPortId = state.getSetting("writer_port_id")!;
    const writerMachineId = state.getMachine("primary")!.machineId!;
    const port = ops.ports.get(writerPortId)!;
    const originalTarget = port.to!;
    port.to = { ...originalTarget, machineId: "mch_wrong" };
    const blocked = await reconcile(deps);
    expect(blocked.writerOk).toBe(false);
    expect(blocked.writerBlocked).toContain("points at mch_wrong");
    expect(state.getSetting("writer_blocked")).toBeTruthy();
    port.to = originalTarget;
    const ok = await reconcile(deps);
    expect(ok.writerOk).toBe(true);
    expect(state.getSetting("writer_blocked")).toBeUndefined();
    expect(port.to.machineId).toBe(writerMachineId);
  });

  it("reconcile completes an interrupted promotion when the port points at the intended target and its fresh port verifies", async () => {
    const { state, ops, deps } = await primed();
    await forkBranch(deps, { id: "b-7004" });
    const target = state.getMachine("b-7004")!;
    const primary = state.getMachine("primary")!;
    const writerPortId = state.getSetting("writer_port_id")!;
    const fresh = await ops.allocatePort({ range: "ports", machineId: primary.machineId!, net: "eth0", port: 5432, name: "fresh" });
    ops.portTargets.set(writerPortId, target.machineId!);
    ops.ports.get(writerPortId)!.to = { machineId: target.machineId!, net: "eth0", port: 5432 };
    state.setSetting(
      "promote_intent",
      JSON.stringify({
        targetId: "b-7004",
        oldWriterId: "primary",
        writerPortId,
        targetMachineId: target.machineId,
        oldWriterMachineId: primary.machineId,
        freshPort: { id: fresh.id, port: fresh.port, address: fresh.address },
      }),
    );
    const res = await reconcile(deps);
    expect(res.writerOk).toBe(true);
    expect(state.getWriter()?.id).toBe("b-7004");
    expect(state.getMachine("primary")?.portId).toBe(fresh.id);
    expect(state.getSetting("promote_intent")).toBeUndefined();
  });
});


class FakeMarkerDb {
  tables = new Set<number>();
  rows = new Map<number, Array<{ token: string; kind: string; markerFor: string | null }>>();
  inserts: Array<{ port: number; token: string; kind: string; markerFor: string | null }> = [];
  copyPreFrom: (() => number[]) | null = null;

  add(port: number, ...rows: Array<{ token: string; kind: string; markerFor?: string | null }>): void {
    const list = this.rows.get(port) ?? [];
    for (const r of rows) list.push({ token: r.token, kind: r.kind, markerFor: r.markerFor ?? null });
    this.rows.set(port, list);
  }

  wrap(base: SqlOps): SqlOps {
    return {
      waitReady: base.waitReady,
      run: base.run,
      query: async <T extends Record<string, unknown>>(port: number, q: string, params?: unknown[], timeoutMs?: number): Promise<T[]> => {
        if (q.includes("to_regclass('offshoot_marker')")) return [{ present: this.tables.has(port) }] as unknown as T[];
        if (q.includes("INSERT INTO offshoot_marker")) {
          const token = String(params?.[0]);
          const kind = String(params?.[1]);
          const markerFor = params?.[2] == null ? null : String(params?.[2]);
          this.inserts.push({ port, token, kind, markerFor });
          if (kind === "branch" && this.copyPreFrom) {
            for (const src of this.copyPreFrom()) {
              for (const r of this.rows.get(src) ?? []) {
                if (r.kind === "pre") this.add(port, r);
              }
            }
          }
          this.add(port, { token, kind, markerFor });
          return [{ epoch: "1700000000", started: "2026-12-24T00:00:00Z", witness: 1 }] as unknown as T[];
        }
        if (q.includes("FROM offshoot_marker WHERE token = $1")) {
          const token = String(params?.[0]);
          const found = (this.rows.get(port) ?? []).some((r) => r.token === token);
          return [{ c: found ? "1" : "0" }] as unknown as T[];
        }
        return base.query(port, q, params, timeoutMs);
      },
    };
  }
}

describe("divergence witness protocol (P1.1)", () => {
  it("records committed pre/post/branch markers only when the fixture marker table exists", async () => {
    const { state, deps } = await primed();
    const parentPort = state.getMachine("primary")!.port!;
    const db = new FakeMarkerDb();
    db.tables.add(parentPort);
    const sql = db.wrap(deps.sql);
    const b = await forkBranch({ ...deps, sql }, { id: "b-w001" });
    const row = state.getMachine("b-w001")!;
    expect(row.witnessPreToken).toMatch(/^[0-9a-f]{16}$/);
    expect(row.witnessPostToken).toMatch(/^[0-9a-f]{16}$/);
    expect(row.witnessBranchToken).toMatch(/^[0-9a-f]{16}$/);
    expect(new Set([row.witnessPreToken, row.witnessPostToken, row.witnessBranchToken]).size).toBe(3);
    expect(db.inserts.map((i) => i.kind)).toEqual(["pre", "post", "branch"]);
    expect(db.inserts[0]!.port).toBe(parentPort);
    expect(db.inserts[1]!.port).toBe(parentPort);
    expect(db.inserts[2]!.port).toBe(b.port!);
    expect(db.inserts[0]!.token).toBe(row.witnessPreToken);
    expect(db.inserts[1]!.token).toBe(row.witnessPostToken);
    expect(db.inserts[2]!.token).toBe(row.witnessBranchToken);
    expect(db.inserts[0]!.markerFor).toBe("primary");
    expect(db.inserts[1]!.markerFor).toBe("primary");
    expect(db.inserts[2]!.markerFor).toBe("b-w001");

    // without the fixture table no witness is invented
    const b2 = await forkBranch(deps, { id: "b-w001b" });
    expect(b2.witnessPreToken).toBeNull();
    expect(b2.witnessPostToken).toBeNull();
    expect(b2.witnessBranchToken).toBeNull();
  });

  it("reports an unproven divergence witness for legacy branches or when the table was absent", async () => {
    const { deps } = await primed();
    await forkBranch(deps, { id: "b-w002" });
    const res = await runChecks(deps, "b-w002");
    const dw = res.checks.find((c) => c.id === "divergence-witness");
    expect(dw?.pass).toBe(false);
    expect(dw?.actual).toContain("unproven — no witness recorded");
  });

  it("passes pre present, post absent and branch token only on the branch; fails on leaks", async () => {
    const { state, deps } = await primed();
    await forkBranch(deps, { id: "b-w003" });
    await forkBranch(deps, { id: "b-w004" });
    const pre = "a1".repeat(8);
    const post = "b2".repeat(8);
    const tok = "c3".repeat(8);
    state.updateMachine("b-w003", { witnessPreToken: pre, witnessPostToken: post, witnessBranchToken: tok });
    const parentPort = state.getMachine("primary")!.port!;
    const branchPort = state.getMachine("b-w003")!.port!;
    const siblingPort = state.getMachine("b-w004")!.port!;
    const db = new FakeMarkerDb();
    db.add(branchPort, { token: pre, kind: "pre" }, { token: tok, kind: "branch" });
    db.add(parentPort, { token: pre, kind: "pre" }, { token: post, kind: "post" });
    db.add(siblingPort, { token: pre, kind: "pre" }, { token: "d4".repeat(8), kind: "branch" });
    const sql = db.wrap(deps.sql);

    let res = await runChecks({ ...deps, sql }, "b-w003");
    let byId = Object.fromEntries(res.checks.map((c) => [c.id, c]));
    expect(byId["witness-pre"]?.pass).toBe(true);
    expect(byId["witness-post"]?.pass).toBe(true);
    expect(byId["branch-token"]?.pass).toBe(true);
    expect(byId["branch-token"]?.actual).toContain("siblings 0 present / 1 checked");

    // branch token appears on the sibling -> fail
    db.add(siblingPort, { token: tok, kind: "branch" });
    res = await runChecks({ ...deps, sql }, "b-w003");
    byId = Object.fromEntries(res.checks.map((c) => [c.id, c]));
    expect(byId["branch-token"]?.pass).toBe(false);
    expect(byId["branch-token"]?.actual).toContain("siblings 1 present");

    // post-capture marker appears on the branch -> fail
    db.add(branchPort, { token: post, kind: "post" });
    res = await runChecks({ ...deps, sql }, "b-w003");
    byId = Object.fromEntries(res.checks.map((c) => [c.id, c]));
    expect(byId["witness-post"]?.pass).toBe(false);

    // branch token leaks to the parent -> fail
    db.add(parentPort, { token: tok, kind: "branch" });
    res = await runChecks({ ...deps, sql }, "b-w003");
    byId = Object.fromEntries(res.checks.map((c) => [c.id, c]));
    expect(byId["branch-token"]?.pass).toBe(false);
  });

  it("records a witness for a child forked from an edited branch and verifies it against that parent", async () => {
    const { state, deps } = await primed();
    const primaryPort = state.getMachine("primary")!.port!;
    const db = new FakeMarkerDb();
    db.tables.add(primaryPort);
    const sql = db.wrap(deps.sql);
    const parent = await forkBranch({ ...deps, sql }, { id: "b-w005" });
    db.tables.add(parent.port!); // the branch copied the schema (and the pre-capture marker)
    db.copyPreFrom = () => [parent.port!];

    const child = await forkBranch({ ...deps, sql }, { id: "b-w005c", parentId: "b-w005" });
    expect(child.parentId).toBe("b-w005");
    expect(child.witnessPreToken).toBeTruthy();
    expect(child.witnessPostToken).toBeTruthy();
    expect(child.witnessBranchToken).toBeTruthy();
    expect(child.witnessBranchToken).not.toBe(parent.witnessBranchToken);

    const res = await runChecks({ ...deps, sql }, "b-w005c");
    const byId = Object.fromEntries(res.checks.map((c) => [c.id, c]));
    expect(byId["witness-pre"]?.pass).toBe(true);
    expect(byId["witness-post"]?.pass).toBe(true);
    expect(byId["branch-token"]?.pass).toBe(true);
    expect(byId["branch-token"]?.actual).toContain("parent absent");
  });

  it("reset keeps inherited pre/post tokens and issues a new branch token", async () => {
    const { state, deps } = await primed();
    const primaryPort = state.getMachine("primary")!.port!;
    const db = new FakeMarkerDb();
    db.tables.add(primaryPort);
    const sql = db.wrap(deps.sql);
    await forkBranch({ ...deps, sql }, { id: "b-w006" });
    const first = state.getMachine("b-w006")!;
    const oldToken = first.witnessBranchToken!;
    db.tables.add(first.port!); // origin point carries the schema and pre-capture marker
    const reset = await resetBranch({ ...deps, sql }, "b-w006");
    const row = state.getMachine("b-w006")!;
    expect(row.witnessPreToken).toBe(first.witnessPreToken);
    expect(row.witnessPostToken).toBe(first.witnessPostToken);
    expect(row.witnessBranchToken).toMatch(/^[0-9a-f]{16}$/);
    expect(row.witnessBranchToken).not.toBe(oldToken);
    expect(reset.status).toBe("running");
    // restored origin point disk has the pre marker (not post, not the old branch token)
    db.add(row.port!, { token: row.witnessPreToken!, kind: "pre" });
    const res = await runChecks({ ...deps, sql }, "b-w006");
    const byId = Object.fromEntries(res.checks.map((c) => [c.id, c]));
    expect(byId["witness-pre"]?.pass).toBe(true);
    expect(byId["witness-post"]?.pass).toBe(true);
    expect(byId["branch-token"]?.pass).toBe(true);
    expect(byId["branch-token"]?.actual).toContain("branch has token");
    const branchTokenInserts = db.inserts.filter((i) => i.kind === "branch" && i.markerFor === "b-w006");
    expect(branchTokenInserts.map((i) => i.token)).toEqual([oldToken, row.witnessBranchToken]);
  });
});


describe("resource journal, reset preflight and pending-release retry (P1.2)", () => {
  it("releases the successful copy when the other copy fails, leaving no orphan", async () => {
    const { state, ops, deps } = await primed();
    let copies = 0;
    const origCopy = ops.copyDisk.bind(ops);
    ops.copyDisk = async (diskId, name) => {
      copies++;
      if (copies === 2) throw new Error("second copy denied");
      return origCopy(diskId, name);
    };
    const disksBefore = ops.disks.size;
    await expect(forkBranch(deps, { id: "b-r001" })).rejects.toThrow(/second copy denied/);
    const row = state.getMachine("b-r001")!;
    expect(row.status).toBe("failed");
    expect(row.bootDiskId).toBeTruthy();
    expect(ops.disks.has(row.bootDiskId!)).toBe(false);
    expect(ops.disks.size).toBe(disksBefore);
    expect(ops.points.size).toBe(0);
    expect(state.listPendingReleases()).toHaveLength(0);
    expect(state.listEvents({ machineId: "b-r001" }).map((e) => e.kind)).toContain("fork.failed");
  });

  it("keeps the row and journals a denied port release, then reconcile retries and deletes it", async () => {
    const { state, ops, deps } = await primed();
    const b = await forkBranch(deps, { id: "b-r002" });
    const portId = b.portId!;
    ops.failOn.push({ when: "releasePort:" + portId, error: new Error("port release denied"), once: true });
    await expect(deleteBranch(deps, "b-r002")).rejects.toMatchObject({ code: "delete-incomplete" });
    const row = state.getMachine("b-r002")!;
    expect(row).toBeDefined();
    expect(row.status).toBe("failed");
    expect(row.error).toContain("delete-incomplete: 1 pending release");
    const pending = state.listPendingReleases();
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ kind: "port", resourceId: portId, reason: "delete" });
    expect(pending[0]?.lastError).toContain("port release denied");
    // the other resources were still released
    expect(ops.machines.has(b.machineId!)).toBe(false);
    expect(ops.disks.has(b.bootDiskId!)).toBe(false);
    expect(ops.points.has(b.originPointId!)).toBe(false);
    expect(ops.ports.has(portId)).toBe(true);

    const rec = await reconcile(deps);
    expect(rec.released).toBe(1);
    expect(rec.pendingReleases).toBe(0);
    expect(state.getMachine("b-r002")).toBeUndefined();
    expect(ops.ports.has(portId)).toBe(false);
    expect(state.listPendingReleases()).toHaveLength(0);
  });

  it("clears a pending release whose resource is already gone from live inventory", async () => {
    const { state, ops, deps } = await primed();
    const b = await forkBranch(deps, { id: "b-r003" });
    ops.failOn.push({ when: "releasePort:" + b.portId!, error: new Error("port release denied"), once: true });
    await expect(deleteBranch(deps, "b-r003")).rejects.toMatchObject({ code: "delete-incomplete" });
    ops.ports.delete(b.portId!); // removed outside Offshoot
    const rec = await reconcile(deps);
    expect(rec.released).toBe(1);
    expect(rec.pendingReleases).toBe(0);
    expect(state.getMachine("b-r003")).toBeUndefined();
    expect(state.listEvents({ limit: 500 }).map((e) => e.kind)).toContain("release.missing");
  });

  it("validates the origin point before touching a running branch on reset", async () => {
    const { state, ops, deps } = await primed();
    const b = await forkBranch(deps, { id: "b-r004" });
    const origGetPoint = ops.getPoint.bind(ops);
    ops.getPoint = async () => {
      throw new Error("no such point pnt_missing");
    };
    await expect(resetBranch(deps, "b-r004")).rejects.toMatchObject({ code: "origin-point-missing" });
    ops.getPoint = origGetPoint;
    expect(state.getMachine("b-r004")?.status).toBe("running");
    expect(state.getMachine("b-r004")?.machineId).toBe(b.machineId);
    expect(ops.machines.has(b.machineId!)).toBe(true);
    expect(ops.ports.has(b.portId!)).toBe(true);
    expect(ops.calls.some((c) => c.startsWith("removeMachine"))).toBe(false);
    expect(state.listEvents({ machineId: "b-r004" }).map((e) => e.kind)).not.toContain("branch.reset.started");

    ops.points.get(b.originPointId!)!.ready = false;
    await expect(resetBranch(deps, "b-r004")).rejects.toMatchObject({ code: "point-not-ready" });
    expect(state.getMachine("b-r004")?.status).toBe("running");
    expect(ops.machines.has(b.machineId!)).toBe(true);

    ops.points.get(b.originPointId!)!.ready = true;
    const again = await resetBranch(deps, "b-r004");
    expect(again.status).toBe("running");
    expect(again.machineId).not.toBe(b.machineId);
  });

  it("marks reset failed with reset-release-pending when a release is denied, and can reset after recovery", async () => {
    const { state, ops, deps } = await primed();
    const b = await forkBranch(deps, { id: "b-r005" });
    ops.failOn.push({ when: "releasePort:" + b.portId!, error: new Error("reset denied"), once: true });
    await expect(resetBranch(deps, "b-r005")).rejects.toMatchObject({ code: "reset-release-pending" });
    const row = state.getMachine("b-r005")!;
    expect(row.status).toBe("failed");
    expect(row.error).toContain("reset-release-pending");
    expect(row.machineId).toBe(b.machineId);
    expect(state.listPendingReleases()).toHaveLength(1);
    expect(state.listPendingReleases()[0]).toMatchObject({ kind: "port", resourceId: b.portId, reason: "reset" });
    expect(ops.machines.size).toBe(1); // no new machine was materialized on top
    expect(state.listMachines()).toHaveLength(2); // primary + failed branch row

    const rec = await reconcile(deps);
    expect(rec.pendingReleases).toBe(0);
    expect(rec.released).toBe(1);
    expect(state.getMachine("b-r005")?.status).toBe("failed");
    expect(state.getMachine("b-r005")?.error).toContain("reset-release-pending");

    const reset = await resetBranch(deps, "b-r005");
    expect(reset.status).toBe("running");
    expect(reset.machineId).not.toBe(b.machineId);
    expect(ops.machines.size).toBe(2);
  });

  it("reconcile finishes a delete interrupted after the row was marked deleting", async () => {
    const { state, ops, deps } = await primed();
    const b = await forkBranch(deps, { id: "b-r006" });
    state.updateMachine("b-r006", { status: "deleting" });
    state.addEvent({ machineId: "b-r006", kind: "branch.delete.started" });
    const rec = await reconcile(deps);
    expect(rec.pendingReleases).toBe(0);
    expect(state.getMachine("b-r006")).toBeUndefined();
    expect(ops.machines.has(b.machineId!)).toBe(false);
    expect(ops.ports.has(b.portId!)).toBe(false);
    expect(ops.disks.has(b.bootDiskId!)).toBe(false);
    expect(ops.points.has(b.originPointId!)).toBe(false);
    expect(state.listEvents({ machineId: "b-r006" }).map((e) => e.kind)).toContain("branch.deleted");
  });

  it("persists pending releases across a restart and reconcile clears them and deletes the row", async () => {
    const root = mkdtempSync(join(tmpdir(), "offshoot-journal-"));
    const config = loadConfig({ OFFSHOOT_DATA_DIR: ".offshoot" }, root);
    const dbPath = join(root, "state.sqlite");
    let state = new State(openDb(dbPath));
    const ops = new FakeOps();
    const sql: SqlOps = fakeSql({}, ops);
    let deps: { ops: FakeOps; state: State; config: ReturnType<typeof loadConfig>; sql: SqlOps } = { ops, state, config, sql };
    await provisionPrimary(deps);
    state.setSetting("expected_total", "1000000");
    state.setSetting("seed_max_transfer_id", "10");
    const b = await forkBranch(deps, { id: "b-r007" });
    ops.failOn.push({ when: "releasePort:" + b.portId!, error: new Error("denied before restart"), once: true });
    await expect(deleteBranch(deps, "b-r007")).rejects.toMatchObject({ code: "delete-incomplete" });
    state.close();

    state = new State(openDb(dbPath));
    deps = { ops, state, config, sql };
    expect(state.listPendingReleases()).toHaveLength(1);
    const rec = await reconcile(deps);
    expect(rec.released).toBe(1);
    expect(rec.pendingReleases).toBe(0);
    expect(state.getMachine("b-r007")).toBeUndefined();
    expect(ops.ports.has(b.portId!)).toBe(false);
    state.close();
  });
});
