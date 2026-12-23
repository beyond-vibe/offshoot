import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { VirtaxError, type Client as SdkClient } from "virtax";
import { loadConfig } from "../src/config.ts";
import { openDb } from "../src/db.ts";
import { State } from "../src/state.ts";
import { OffshootError } from "../src/errors.ts";
import { provisionPrimary } from "../src/virtax/provision.ts";
import { forkBranch } from "../src/virtax/branches.ts";
import { createVirtaxOps } from "../src/virtax/client.ts";
import { FakeOps, fakeSql } from "./helpers/fake-ops.ts";

function setup(env: Record<string, string> = {}) {
  const root = mkdtempSync(join(tmpdir(), "offshoot-branches-"));
  const config = loadConfig({ OFFSHOOT_DATA_DIR: ".offshoot", ...env }, root);
  const state = new State(openDb(":memory:"));
  const ops = new FakeOps();
  const sql = fakeSql();
  return { root, config, state, ops, sql, deps: { ops, state, config, sql } };
}

describe("primary provisioning", () => {
  it("creates the Postgres primary once and records writer settings", async () => {
    const { state, ops, sql, deps } = setup();
    const first = await provisionPrimary(deps);
    expect(first.created).toBe(true);
    expect(first.machine).toMatchObject({ id: "primary", kind: "primary", status: "running", isWriter: true });
    expect(first.machine.machineId).toMatch(/^mch_/);
    expect(first.machine.port).toBeGreaterThanOrEqual(31000);
    expect(state.getSetting("primary_pg_started_at")).toBe("1700000000");
    expect(state.getSetting("writer_machine_id")).toBe("primary");
    expect(state.getSetting("writer_port_id")).toBe(first.machine.portId);
    expect(sql.waited).toHaveLength(1);
    expect(ops.calls).toContain("createOciImage:docker.io/library/postgres:17");
    expect(ops.calls).toContain("ensureNetwork:offshoot-primary");
    expect(ops.calls).toContain("ensureNetwork:offshoot-branches");

    const second = await provisionPrimary(deps);
    expect(second.created).toBe(false);
    expect(second.machine.machineId).toBe(first.machine.machineId);
    expect(ops.calls.filter((c) => c.startsWith("createMachineFromImage"))).toHaveLength(1);
  });

  it("cleans up and leaves no row if the machine never becomes ready", async () => {
    const { state, ops, deps } = setup();
    ops.failOn.push({ when: "waitRunning", error: new OffshootError("fork-not-ready", "never running", 504) });
    await expect(provisionPrimary(deps)).rejects.toMatchObject({ code: "fork-not-ready" });
    expect(state.getMachine("primary")).toBeUndefined();
    expect(ops.machines.size).toBe(0);
    expect(ops.ports.size).toBe(0);
  });
});

describe("fork orchestration", () => {
  async function primed(env: Record<string, string> = {}) {
    const s = setup(env);
    await provisionPrimary(s.deps);
    s.ops.calls.length = 0;
    return s;
  }

  it("captures, copies both frozen disks, creates on the branch network and waits for SQL", async () => {
    const { state, ops, sql, deps } = await primed();
    const branch = await forkBranch(deps, { label: "after billing fix", id: "b-9c1e" });
    expect(branch).toMatchObject({ id: "b-9c1e", kind: "branch", parentId: "primary", status: "running", label: "after billing fix" });
    expect(branch.machineId).toMatch(/^mch_/);
    expect(branch.originPointId).toMatch(/^pnt_/);
    expect(branch.bootDiskId).toMatch(/^dsk_/);
    expect(branch.dataDiskId).toMatch(/^dsk_/);
    expect(branch.port).toBeGreaterThanOrEqual(31000);
    expect(branch.timings?.captureMs).toBeGreaterThanOrEqual(0);
    expect(branch.timings?.copyMs).toBeGreaterThanOrEqual(0);
    expect(branch.timings?.createMs).toBeGreaterThanOrEqual(0);
    expect(branch.timings?.readyMs).toBeGreaterThanOrEqual(0);
    expect(branch.timings?.totalMs).toBeGreaterThanOrEqual(0);
    expect(sql.waited).toContain(branch.port);
    expect(ops.calls).toContain("createMachineFromPoint:offshoot-b-9c1e:offshoot-branches");
    expect(ops.calls.filter((c) => c.startsWith("copyDisk:"))).toHaveLength(2);
    const events = state.listEvents({ machineId: "b-9c1e" }).map((e) => e.kind);
    expect(events).toEqual([
      "fork.requested",
      "fork.capture.started",
      "fork.capture.done",
      "fork.copy.started",
      "fork.copy.done",
      "fork.create.started",
      "fork.create.done",
      "fork.ready",
    ]);
    // primary untouched
    expect(state.getMachine("primary")?.status).toBe("running");
    expect(state.getWriter()?.id).toBe("primary");
  });

  it("marks the row failed and compensates when capture fails", async () => {
    const { state, ops, deps } = await primed();
    ops.failOn.push({ when: "capture", error: new OffshootError("virtax-unreachable", "cluster went away", 503) });
    await expect(forkBranch(deps, { id: "b-aaaa" })).rejects.toMatchObject({ code: "virtax-unreachable" });
    const row = state.getMachine("b-aaaa");
    expect(row?.status).toBe("failed");
    expect(row?.error).toContain("virtax-unreachable");
    expect(state.listEvents({ machineId: "b-aaaa" }).map((e) => e.kind)).toContain("fork.failed");
    expect(ops.machines.size).toBe(1); // primary only
  });

  it("compensates port, disks, point and machine when the branch never starts", async () => {
    const { state, ops, deps } = await primed();
    ops.failOn.push({ when: "waitRunning", error: new OffshootError("fork-not-ready", "never running", 504) });
    await expect(forkBranch(deps, { id: "b-bbbb" })).rejects.toMatchObject({ code: "fork-not-ready" });
    const row = state.getMachine("b-bbbb");
    expect(row?.status).toBe("failed");
    expect(ops.calls.some((c) => c.startsWith("removeMachine:mch_"))).toBe(true);
    expect(ops.calls.some((c) => c.startsWith("releasePort:prt_"))).toBe(true);
    expect(ops.calls.some((c) => c.startsWith("removePoint:pnt_"))).toBe(true);
    expect(ops.machines.size).toBe(1);
    expect(ops.ports.size).toBe(1); // only primary's
    expect(ops.points.size).toBe(0);
  });

  it("cleans up when Postgres never accepts queries on the branch port", async () => {
    const s = setup();
    await provisionPrimary(s.deps);
    const failingSql = fakeSql({ waitReady: async () => { throw new Error("timeout"); } });
    await expect(forkBranch({ ...s.deps, sql: failingSql }, { id: "b-cccc" })).rejects.toMatchObject({ code: "virtax-unknown" });
    expect(s.state.getMachine("b-cccc")?.status).toBe("failed");
    expect(s.ops.machines.size).toBe(1);
    expect(s.ops.ports.size).toBe(1);
  });

  it("enforces parent running and the branch limit", async () => {
    const { state, ops, deps } = await primed({ OFFSHOOT_MAX_BRANCHES: "1" });
    state.updateMachine("primary", { status: "hibernated" });
    await expect(forkBranch(deps, { id: "b-dddd" })).rejects.toMatchObject({ code: "parent-not-running" });
    state.updateMachine("primary", { status: "running" });
    await forkBranch(deps, { id: "b-eeee" });
    await expect(forkBranch(deps, { id: "b-ffff" })).rejects.toMatchObject({ code: "branch-limit" });
    expect(state.getMachine("b-ffff")).toBeUndefined();
    expect(state.listMachines().filter((m) => m.kind === "branch")).toHaveLength(1);
    expect(ops.machines.size).toBe(2);
  });
});

describe("virtax error mapping and copy retry", () => {
  it("maps a VirtaxError conflict to an OffshootError with its virtax code", async () => {
    const fakeClient = {
      network: {
        list: async () => {
          throw new VirtaxError({ class: "conflict", code: "wrong-phase", phase: "running", message: "wrong phase" });
        },
      },
    } as unknown as SdkClient;
    const ops = createVirtaxOps(fakeClient);
    await expect(ops.ensureNetwork("x")).rejects.toMatchObject({ code: "virtax-wrong-phase", virtaxCode: "wrong-phase", httpStatus: 409 });
  });

  it("retries disk copy while the worker has not let go of the disk", async () => {
    let attempts = 0;
    const fakeClient = {
      disk: {
        copy: async () => {
          attempts++;
          if (attempts < 2) {
            throw new VirtaxError({ class: "conflict", code: "disk-not-let-go", disk: "dsk_x", worker: "worker-0", message: "not let go" });
          }
          return { id: "dsk_copy", name: "copy" };
        },
      },
    } as unknown as SdkClient;
    const ops = createVirtaxOps(fakeClient);
    const out = await ops.copyDisk("dsk_source", "copy");
    expect(out.id).toBe("dsk_copy");
    expect(attempts).toBe(2);
  });
});
