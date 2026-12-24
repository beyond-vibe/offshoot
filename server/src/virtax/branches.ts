import { randomBytes } from "node:crypto";
import type { MachineRecord, PendingReleaseRecord, ReleaseKind, State } from "../state.ts";
import type { Config } from "../config.ts";
import { OffshootError } from "../errors.ts";
import {
  readFacts,
  readMaxTransferId,
  readStartTime,
  readMarker,
  setMarker,
  waitMarker,
  buildChecks,
  hasMarkerTable,
  readStartAndInsertMarker,
  hasMarker,
  type SqlOps,
} from "../services/checks.ts";
import type { Check, ChecksResponse, Timings } from "../../../shared/src/types.ts";
import { CHECKS, MAX_BRANCHES, NETWORK_BRANCHES, PGDATA_MOUNT, PG_PORT } from "../../../shared/src/constants.ts";
import type { VirtaxOps, VxPoint } from "./client.ts";
import { newBranchId, branchMachineName, branchPointName, primaryMachineName } from "./names.ts";

export interface ForkDeps {
  ops: VirtaxOps;
  state: State;
  config: Config;
  sql: SqlOps;
  now?: () => Date;
}

export interface ForkOptions {
  parentId?: string;
  label?: string;
  /** Test hook only; the API never sets this. */
  id?: string;
}

const ACTIVE_STATUSES = new Set(["creating", "running", "hibernated", "promoting"]);
const nowIso = (deps: { now?: () => Date }) => (deps.now ?? (() => new Date()))().toISOString();
const elapsed = (started: number) => Math.round(performance.now() - started);
const shortSuffix = () => Math.random().toString(36).slice(2, 6);

function asOffshootError(e: unknown): OffshootError {
  if (e instanceof OffshootError) return e;
  return new OffshootError("virtax-unknown", (e as Error)?.message ?? String(e), 502);
}

function assertStateNotBlocked(state: State): void {
  const reason = state.getSetting("writer_blocked");
  if (reason) throw new OffshootError("writer-blocked", `Writer state is blocked: ${reason}. Run reconcile.`, 409);
}

export function activeBranchCount(state: State): number {
  return state.listMachines().filter((m) => m.kind === "branch" && ACTIVE_STATUSES.has(m.status)).length;
}

function mustMachine(state: State, id: string): MachineRecord {
  const m = state.getMachine(id);
  if (!m) throw new OffshootError("no-such-machine", `no machine ${id}`, 404);
  return m;
}

function writerIdOf(state: State): string | undefined {
  return state.getSetting("writer_machine_id") ?? state.getWriter()?.id;
}

function childrenOf(state: State, id: string): MachineRecord[] {
  return state.listMachines().filter((m) => m.parentId === id);
}

function assertBranchNotWriter(state: State, m: MachineRecord, action: string): void {
  if (m.kind !== "branch") throw new OffshootError("primary-protected", `the primary cannot ${action}`, 409);
  if (m.isWriter || writerIdOf(state) === m.id) throw new OffshootError("writer-protected", `the writer cannot ${action}`, 409);
}

function isMissingReleaseError(e: unknown): boolean {
  if (e instanceof OffshootError) {
    if ((e.detail as { failureClass?: string } | undefined)?.failureClass === "missing") return true;
    if (/^(no-such|missing)/.test(e.code)) return true;
  }
  const message = e instanceof Error ? e.message : String(e);
  const code = (e as { code?: string } | null)?.code;
  if (code === "404" || code === "ENOENT") return true;
  return /no[- ]such|not found|does not exist|missing/i.test(message);
}

/** Releases one resource; missing counts as success, any other failure is journaled and returns false. */
export async function releaseResource(
  ops: VirtaxOps,
  state: State,
  kind: ReleaseKind,
  id: string,
  reason: string,
): Promise<boolean> {
  try {
    if (kind === "machine") await ops.removeMachine(id);
    else if (kind === "port") await ops.releasePort(id);
    else if (kind === "disk") await ops.removeDisk(id);
    else if (kind === "point") await ops.removePoint(id);
    state.removePendingRelease(kind, id);
    return true;
  } catch (e) {
    if (isMissingReleaseError(e)) {
      state.removePendingRelease(kind, id);
      return true;
    }
    const message = (e as Error)?.message ?? String(e);
    state.upsertPendingRelease({ kind, resourceId: id, reason, lastError: message });
    return false;
  }
}

type ResourceRow = Pick<MachineRecord, "machineId" | "portId" | "bootDiskId" | "dataDiskId" | "originPointId">;

function resourcesOf(row: ResourceRow, includeOriginPoint: boolean): Array<{ kind: ReleaseKind; id: string }> {
  const out: Array<{ kind: ReleaseKind; id: string }> = [];
  if (row.machineId) out.push({ kind: "machine", id: row.machineId });
  if (row.portId) out.push({ kind: "port", id: row.portId });
  if (row.bootDiskId) out.push({ kind: "disk", id: row.bootDiskId });
  if (row.dataDiskId) out.push({ kind: "disk", id: row.dataDiskId });
  if (includeOriginPoint && row.originPointId) out.push({ kind: "point", id: row.originPointId });
  return out;
}

/** Releases all resources of a row in order; keeps going on failure, journals every failure, and reports what is still pending. */
async function releaseResources(
  ops: VirtaxOps,
  state: State,
  row: ResourceRow,
  options: { removeOriginPoint: boolean; reason: string },
): Promise<{ ok: boolean; failed: PendingReleaseRecord[] }> {
  const failed: PendingReleaseRecord[] = [];
  for (const res of resourcesOf(row, options.removeOriginPoint)) {
    const ok = await releaseResource(ops, state, res.kind, res.id, options.reason);
    if (!ok) {
      const pending = state.getPendingRelease(res.kind, res.id);
      if (pending) failed.push(pending);
    }
  }
  return { ok: failed.length === 0, failed };
}

interface Inventory {
  machines: Set<string>;
  ports: Set<string>;
  disks: Set<string>;
  points: Set<string>;
}

function inventoryHas(inv: Inventory, kind: ReleaseKind, id: string): boolean {
  if (kind === "machine") return inv.machines.has(id);
  if (kind === "port") return inv.ports.has(id);
  if (kind === "disk") return inv.disks.has(id);
  return inv.points.has(id);
}

/** Retries journaled releases against live inventory; resources already gone are cleared as success. */
export async function retryPendingReleases(
  deps: Pick<ForkDeps, "ops" | "state">,
  inventory?: Inventory,
): Promise<{ released: number; pending: PendingReleaseRecord[] }> {
  const { ops, state } = deps;
  const pending = state.listPendingReleases();
  if (pending.length === 0) return { released: 0, pending: [] };
  let inv = inventory;
  if (!inv) {
    const [machines, ports, disks, points] = await Promise.all([ops.listMachines(), ops.listPorts(), ops.listDisks(), ops.listPoints()]);
    inv = {
      machines: new Set(machines.map((m) => m.id)),
      ports: new Set(ports.map((p) => p.id)),
      disks: new Set(disks.map((d) => d.id)),
      points: new Set(points.map((p) => p.id)),
    };
  }
  let released = 0;
  for (const item of pending) {
    if (!inventoryHas(inv, item.kind, item.resourceId)) {
      state.removePendingRelease(item.kind, item.resourceId);
      released++;
      state.addEvent({ kind: "release.missing", data: { kind: item.kind, resourceId: item.resourceId } });
      continue;
    }
    const ok = await releaseResource(ops, state, item.kind, item.resourceId, item.reason ?? "retry");
    if (ok) {
      released++;
      state.addEvent({ kind: "release.retried", data: { kind: item.kind, resourceId: item.resourceId } });
    }
  }
  return { released, pending: state.listPendingReleases() };
}

async function materializeFromPoint(
  deps: ForkDeps,
  id: string,
  point: VxPoint,
  timings: Timings,
  started: number,
): Promise<MachineRecord> {
  const { ops, state, config, sql } = deps;
  const name = branchMachineName(id);
  const suffix = shortSuffix();

  const frozenBoot = point.disks.boot;
  const frozenData = point.disks.data;
  if (!frozenBoot || !frozenData) {
    throw new OffshootError("point-missing-disks", "captured point does not list both boot and data disks", 500);
  }

  // instant COW copies of both frozen disks; persist each handle as soon as it exists so failure cleanup can release it
  const copyStart = performance.now();
  state.addEvent({ machineId: id, kind: "fork.copy.started" });
  const [bootResult, dataResult] = await Promise.allSettled([
    ops.copyDisk(frozenBoot, `${name}-boot-${suffix}`),
    ops.copyDisk(frozenData, `${name}-data-${suffix}`),
  ]);
  timings.copyMs = elapsed(copyStart);
  if (bootResult.status === "fulfilled") state.updateMachine(id, { bootDiskId: bootResult.value.id });
  if (dataResult.status === "fulfilled") state.updateMachine(id, { dataDiskId: dataResult.value.id });
  if (bootResult.status === "rejected" || dataResult.status === "rejected") {
    const reason = bootResult.status === "rejected" ? bootResult.reason : (dataResult as PromiseRejectedResult).reason;
    throw reason instanceof Error ? reason : new Error(String(reason));
  }
  const bootCopy = bootResult.value;
  const dataCopy = dataResult.value;
  state.addEvent({ machineId: id, kind: "fork.copy.done", data: { ms: timings.copyMs } });

  // create the machine from the point on the isolated branch network, allocate a port, wait for it to run
  const createStart = performance.now();
  state.addEvent({ machineId: id, kind: "fork.create.started" });
  const network = await ops.ensureNetwork(NETWORK_BRANCHES);
  const machine = await ops.createMachineFromPoint({
    name,
    point,
    bootDisk: bootCopy,
    dataDisk: dataCopy,
    dataMountAt: PGDATA_MOUNT,
    network,
  });
  state.updateMachine(id, { machineId: machine.id, networkId: network.id });

  const port = await ops.allocatePort({
    range: config.portRange,
    machineId: machine.id,
    net: "eth0",
    port: PG_PORT,
    name: `${name}-port-${suffix}`,
  });
  state.updateMachine(id, { portId: port.id, port: port.port, address: port.address });

  await ops.waitRunning(machine.id, 60_000);
  timings.createMs = elapsed(createStart);
  state.addEvent({ machineId: id, kind: "fork.create.done", data: { ms: timings.createMs, machineId: machine.id } });

  // wait for Postgres to accept queries on the branch's own port, then verify continuity against the capture reference
  const readyStart = performance.now();
  await sql.waitReady(port.port, 30_000);
  const rowNow = state.getMachine(id);
  const referenceEpoch = rowNow?.parentPgStartedAt ?? null;
  if (!referenceEpoch) {
    throw new OffshootError("continuity-unknown", "no parent capture start reference was recorded for this fork", 409);
  }
  const branchToken = rowNow?.witnessPreToken && rowNow?.witnessPostToken ? randomBytes(8).toString("hex") : null;
  let branchStart: { epoch: string; started: string; witness?: boolean };
  if (branchToken) {
    // Read the branch start time and insert its unique marker in one statement.
    branchStart = await readStartAndInsertMarker(sql, port.port, branchToken, "branch", id);
  } else {
    branchStart = await readStartTime(sql, port.port);
  }
  if (branchStart.epoch !== referenceEpoch) {
    throw new OffshootError(
      "continuity-failed",
      `branch Postgres started at ${branchStart.started}, but the parent at capture started at ${rowNow?.parentPgStartedText ?? referenceEpoch}`,
      500,
    );
  }
  if (branchToken && branchStart.witness) {
    state.updateMachine(id, { witnessBranchToken: branchToken });
  }
  timings.readyMs = elapsed(readyStart);
  timings.totalMs = elapsed(started);

  const updated = state.updateMachine(id, { status: "running", timings, readyAt: nowIso(deps), error: null });
  state.addEvent({
    machineId: id,
    kind: "fork.ready",
    data: { timings, machineId: machine.id, port: port.port, started: branchStart.started, parentStarted: rowNow?.parentPgStartedText ?? referenceEpoch },
  });
  if (!updated) throw new OffshootError("state-error", "branch row disappeared", 500);
  return updated;
}

export function assertForkable(deps: Pick<ForkDeps, "state" | "config">, parentId?: string): MachineRecord {
  const { state, config } = deps;
  const resolvedParentId = parentId ?? writerIdOf(state);
  if (!resolvedParentId) throw new OffshootError("no-primary", "No primary database yet. Run pnpm setup:primary first.", 409);
  const parent = mustMachine(state, resolvedParentId);
  if (parent.status !== "running" || !parent.machineId) {
    throw new OffshootError("parent-not-running", `${parent.name} is ${parent.status}; fork from a running machine`, 409);
  }
  const limit = Math.min(config.maxBranches, MAX_BRANCHES);
  if (activeBranchCount(state) >= limit) {
    throw new OffshootError("branch-limit", `Branch limit ${limit} reached. Delete a branch first.`, 409);
  }
  return parent;
}

export async function forkBranch(deps: ForkDeps, options: ForkOptions = {}): Promise<MachineRecord> {
  const { ops, state } = deps;
  assertStateNotBlocked(state);
  const parent = assertForkable(deps, options.parentId);

  const id = options.id ?? newBranchId((candidate) => !!state.getMachine(candidate));
  if (state.getMachine(id)) throw new OffshootError("branch-exists", `machine id ${id} already exists`, 409);
  const name = branchMachineName(id);
  state.insertMachine({
    id,
    kind: "branch",
    name,
    label: options.label ?? null,
    parentId: parent.id,
    status: "creating",
    createdAt: nowIso(deps),
  });
  state.addEvent({ machineId: id, kind: "fork.requested", data: { parentId: parent.id, label: options.label ?? null } });

  const started = performance.now();
  const timings: Timings = {};

  try {
    // Continuity reference: the parent's real Postgres start immediately before capture, verified again after capture.
    if (!parent.port) throw new OffshootError("parent-no-port", `${parent.name} has no port to read its Postgres start time`, 409);
    // Fixture-only divergence witness: a committed marker before capture, and another after capture.
    // Reading the start time and inserting the marker share one committed statement so they are ordered atomically.
    let witness = false;
    try {
      witness = await hasMarkerTable(deps.sql, parent.port);
    } catch {
      witness = false;
    }
    const preToken = randomBytes(8).toString("hex");
    let before: { epoch: string; started: string };
    if (witness) {
      const r = await readStartAndInsertMarker(deps.sql, parent.port, preToken, "pre", parent.id);
      witness = r.witness;
      before = { epoch: r.epoch, started: r.started };
    } else {
      before = await readStartTime(deps.sql, parent.port);
    }
    state.updateMachine(id, {
      parentPgStartedAt: before.epoch,
      parentPgStartedText: before.started,
      ...(witness ? { witnessPreToken: preToken } : {}),
    });

    const capStart = performance.now();
    state.addEvent({ machineId: id, kind: "fork.capture.started", data: { parentId: parent.id, parentStarted: before.started } });
    const point = await ops.capture(parent.machineId!, branchPointName(id));
    timings.captureMs = elapsed(capStart);
    state.updateMachine(id, { originPointId: point.id });
    state.addEvent({ machineId: id, kind: "fork.capture.done", data: { pointId: point.id, ms: timings.captureMs } });

    const postToken = randomBytes(8).toString("hex");
    let after: { epoch: string; started: string };
    if (witness) {
      const r = await readStartAndInsertMarker(deps.sql, parent.port, postToken, "post", parent.id);
      witness = r.witness;
      after = { epoch: r.epoch, started: r.started };
    } else {
      after = await readStartTime(deps.sql, parent.port);
    }
    state.updateMachine(id, {
      parentPgStartedAfter: after.epoch,
      parentPgStartedAfterText: after.started,
      ...(witness ? { witnessPostToken: postToken } : { witnessPreToken: null }),
    });
    if (after.epoch !== before.epoch) {
      throw new OffshootError("parent-restarted-during-capture", `parent Postgres restarted during capture (${before.started} -> ${after.started})`, 409);
    }
    // Point-in-time boundary: the parent's highest transfer id just after capture (>= the snapshot's max).
    // Storing it makes the check correct for a child of an edited branch, not only for a child of the writer.
    let parentMaxTransferId: string | null = null;
    try {
      parentMaxTransferId = await readMaxTransferId(deps.sql, parent.port);
    } catch {
      parentMaxTransferId = null;
    }
    state.updateMachine(id, { parentMaxTransferId });
    return await materializeFromPoint(deps, id, point, timings, started);
  } catch (e) {
    const err = asOffshootError(e);
    state.updateMachine(id, { status: "failed", error: `${err.code}: ${err.message}`.slice(0, 1000), timings });
    state.addEvent({ machineId: id, kind: "fork.failed", data: { code: err.code, message: err.message } });
    const row = state.getMachine(id);
    if (row) {
      const rel = await releaseResources(ops, state, row, { removeOriginPoint: true, reason: "fork-failed" });
      if (!rel.ok) state.addEvent({ machineId: id, kind: "fork.cleanup.pending", data: { failed: rel.failed } });
    }
    throw err;
  }
}

export async function hibernateBranch(deps: ForkDeps, id: string): Promise<MachineRecord> {
  const { ops, state } = deps;
  assertStateNotBlocked(state);
  const m = mustMachine(state, id);
  assertBranchNotWriter(state, m, "hibernate");
  if (m.status === "hibernated") return m;
  if (m.status !== "running" || !m.machineId) {
    throw new OffshootError("wrong-state", `${m.name} is ${m.status}; only a running branch can hibernate`, 409);
  }
  state.addEvent({ machineId: id, kind: "branch.hibernate.started" });
  try {
    await ops.hibernate(m.machineId, 60_000);
    const updated = state.updateMachine(id, { status: "hibernated", hibernatedAt: nowIso(deps), error: null });
    state.addEvent({ machineId: id, kind: "branch.hibernated" });
    return updated!;
  } catch (e) {
    const err = asOffshootError(e);
    state.updateMachine(id, { error: `${err.code}: ${err.message}`.slice(0, 1000) });
    state.addEvent({ machineId: id, kind: "branch.hibernate.failed", data: { code: err.code, message: err.message } });
    throw err;
  }
}

export async function wakeBranch(deps: ForkDeps, id: string): Promise<MachineRecord> {
  const { ops, state, sql } = deps;
  assertStateNotBlocked(state);
  const m = mustMachine(state, id);
  if (m.kind !== "branch") throw new OffshootError("primary-protected", "the primary is not hibernated", 409);
  if (m.status === "running") return m;
  if (m.status !== "hibernated" || !m.machineId || !m.port) {
    throw new OffshootError("wrong-state", `${m.name} is ${m.status}; only a hibernated branch can wake`, 409);
  }
  state.addEvent({ machineId: id, kind: "branch.wake.started" });
  try {
    await ops.wake(m.machineId, 60_000);
    await sql.waitReady(m.port, 30_000);
    const updated = state.updateMachine(id, { status: "running", error: null });
    state.addEvent({ machineId: id, kind: "branch.woken" });
    return updated!;
  } catch (e) {
    const err = asOffshootError(e);
    state.updateMachine(id, { error: `${err.code}: ${err.message}`.slice(0, 1000) });
    state.addEvent({ machineId: id, kind: "branch.wake.failed", data: { code: err.code, message: err.message } });
    throw err;
  }
}

export interface PromoteResult {
  machine: MachineRecord;
  writerId: string;
  previousWriter: MachineRecord;
}

function blockWriter(state: State, reason: string, machineId?: string | null): void {
  state.setSetting("writer_blocked", reason);
  state.addEvent({ machineId: machineId ?? null, kind: "writer.blocked", data: { reason } });
}

function writerPortOf(state: State): { portId: string; portNumber: number } {
  const portId = state.getSetting("writer_port_id");
  const portNumber = Number(state.getSetting("writer_port"));
  if (!portId || !Number.isFinite(portNumber) || portNumber <= 0) {
    throw new OffshootError("invalid-state", "writer_port_id / writer_port setting is missing", 500);
  }
  return { portId, portNumber };
}

export async function promoteBranch(deps: ForkDeps, id: string): Promise<PromoteResult> {
  const { ops, state, config, sql } = deps;
  assertStateNotBlocked(state);

  const target = mustMachine(state, id);
  const oldWriterId = writerIdOf(state);
  if (target.isWriter || oldWriterId === target.id) throw new OffshootError("already-writer", `${target.name} is already the writer`, 409);
  if (target.status !== "running" || !target.machineId || !target.port) {
    throw new OffshootError("wrong-state", `${target.name} is ${target.status}; only a running branch can be promoted`, 409);
  }
  if (!oldWriterId) throw new OffshootError("no-primary", "no writer is recorded", 409);
  const oldWriter = mustMachine(state, oldWriterId);
  if (oldWriter.status !== "running" || !oldWriter.machineId || !oldWriter.port) {
    throw new OffshootError("writer-not-running", `the current writer ${oldWriter.name} is ${oldWriter.status}`, 409);
  }
  const { portId: writerPortId, portNumber: writerPortNumber } = writerPortOf(state);

  // Preflight: the stable writer port must actually reach the recorded old writer.
  let livePort;
  try {
    livePort = await ops.getPort(writerPortId);
  } catch (e) {
    const reason = `cannot read the stable writer port from virtax: ${(e as Error).message}`;
    blockWriter(state, reason, oldWriter.id);
    throw new OffshootError("writer-blocked", `Writer state is blocked: ${reason}. Run reconcile.`, 409);
  }
  if (!livePort.to || livePort.to.machineId !== oldWriter.machineId) {
    const reason = `stable writer port ${writerPortId} points at ${livePort.to?.machineId ?? "nothing"}, local writer is ${oldWriter.id}`;
    blockWriter(state, reason, oldWriter.id);
    throw new OffshootError("writer-blocked", `Writer state is blocked: ${reason}. Run reconcile.`, 409);
  }
  await sql.waitReady(writerPortNumber, 10_000);
  const ownMarker = await readMarker(sql, oldWriter.port);
  const stableMarker = await readMarker(sql, writerPortNumber);
  if (stableMarker !== ownMarker) {
    const reason = "the stable writer port and the old writer's own port answer with different machine identities";
    blockWriter(state, reason, oldWriter.id);
    throw new OffshootError("writer-blocked", `Writer state is blocked: ${reason}. Run reconcile.`, 409);
  }

  state.addEvent({ machineId: target.id, kind: "promote.started", data: { previousWriterId: oldWriter.id, writerPortId } });
  state.updateMachine(target.id, { status: "promoting", error: null });

  const token = randomBytes(12).toString("hex");
  let freshPort: Awaited<ReturnType<VirtaxOps["allocatePort"]>> | undefined;
  let pointed = false;
  let attempted = false;

  try {
    // 0. put a unique machine marker on the target so SQL through a port can prove which machine it reached
    await setMarker(sql, target.port, token);
    if ((await readMarker(sql, writerPortNumber)) === token) {
      throw new OffshootError("promote-verify-failed", "the stable writer port already reaches the target before the switch", 500);
    }

    // 1. give the old writer its own port and prove that port reaches the old writer
    attempted = true;
    freshPort = await ops.allocatePort({
      range: config.portRange,
      machineId: oldWriter.machineId,
      net: "eth0",
      port: PG_PORT,
      name: `${branchMachineName(target.id)}-demoted`,
    });
    const freshInfo = await ops.getPort(freshPort.id);
    if (!freshInfo.to || freshInfo.to.machineId !== oldWriter.machineId) {
      throw new OffshootError("promote-verify-failed", "the old writer's new port does not target the old writer", 502);
    }
    await sql.waitReady(freshPort.port, 15_000);
    if ((await readMarker(sql, freshPort.port)) !== ownMarker) {
      throw new OffshootError("promote-verify-failed", "the old writer's new port reaches a different machine than the old writer", 502);
    }

    // 2. persist switch intent before touching the stable writer port
    state.setSetting(
      "promote_intent",
      JSON.stringify({
        targetId: target.id,
        oldWriterId: oldWriter.id,
        writerPortId,
        targetMachineId: target.machineId,
        oldWriterMachineId: oldWriter.machineId,
        freshPort: { id: freshPort.id, port: freshPort.port, address: freshPort.address },
        token,
        startedAt: new Date().toISOString(),
      }),
    );

    // 3. switch the stable writer port and verify both the control-plane target and the SQL connection identity
    await ops.pointPort(writerPortId, { machineId: target.machineId, net: "eth0", port: PG_PORT });
    pointed = true;
    const readback = await ops.getPort(writerPortId);
    if (!readback.to || readback.to.machineId !== target.machineId) {
      throw new OffshootError("promote-verify-failed", "the stable writer port does not point at the target after the switch", 502);
    }
    await sql.waitReady(writerPortNumber, 15_000);
    const seen = await waitMarker(sql, writerPortNumber, token, 4000);
    if (seen !== token) {
      throw new OffshootError("promote-verify-failed", "the connection through the stable writer port is not the promoted machine", 502);
    }
  } catch (e) {
    const err = asOffshootError(e);
    if (!attempted) {
      if (freshPort) await releaseResource(ops, state, "port", freshPort.id, "promote-rollback");
      state.updateMachine(target.id, { status: "running", error: `${err.code}: ${err.message}`.slice(0, 1000) });
      state.addEvent({ machineId: target.id, kind: "promote.failed", data: { code: err.code, message: err.message, rolledBack: true } });
      throw err;
    }

    // Try to put the stable writer port back on the old writer and prove it with the old identity.
    let rolledBack = true;
    let rollbackError = "";
    if (pointed) {
      try {
        await ops.pointPort(writerPortId, { machineId: oldWriter.machineId, net: "eth0", port: PG_PORT });
        const rb = await ops.getPort(writerPortId);
        if (!rb.to || rb.to.machineId !== oldWriter.machineId) throw new Error("port readback does not match the old writer");
        await sql.waitReady(writerPortNumber, 10_000);
        const rbMarker = await waitMarker(sql, writerPortNumber, ownMarker, 4000);
        if (rbMarker !== ownMarker) throw new Error("connection identity through the stable writer port is not the old writer");
      } catch (re) {
        rolledBack = false;
        rollbackError = (re as Error).message;
      }
    }

    if (!rolledBack) {
      const reason = `promotion rollback failed (${err.code}: ${err.message}); rollback: ${rollbackError}; stable writer port state is unknown`;
      blockWriter(state, reason, target.id);
      state.updateMachine(target.id, { status: "running", error: `${err.code}: ${err.message}`.slice(0, 1000) });
      state.addEvent({ machineId: target.id, kind: "promote.failed", data: { code: err.code, message: err.message, blocked: true } });
      throw new OffshootError("writer-blocked", `Writer state is blocked: ${reason}. Run reconcile.`, 409);
    }

    if (freshPort) await releaseResource(ops, state, "port", freshPort.id, "promote-rollback");
    state.deleteSetting("promote_intent");
    state.updateMachine(target.id, { status: "running", error: `${err.code}: ${err.message}`.slice(0, 1000) });
    state.addEvent({ machineId: target.id, kind: "promote.failed", data: { code: err.code, message: err.message, rolledBack: true } });
    throw new OffshootError(err.code === "promote-verify-failed" ? "promote-verify-failed" : "promote-failed", `${err.message} (rolled back; writer unchanged)`, err.httpStatus);
  }

  // 4. commit local roles atomically
  const previousOwnPortId = oldWriter.portId;
  state.commitPromotion({
    targetId: target.id,
    oldWriterId: oldWriter.id,
    freshPort: { id: freshPort!.id, port: freshPort!.port, address: freshPort!.address },
    promotedAt: nowIso(deps),
  });
  const updatedTarget = state.getMachine(target.id)!;
  const updatedOld = state.getMachine(oldWriter.id)!;
  state.addEvent({
    machineId: target.id,
    kind: "machine.promoted",
    data: { writerId: target.id, previousWriterId: oldWriter.id, writerPortId, oldWriterPort: freshPort!.port },
  });
  if (previousOwnPortId && previousOwnPortId !== writerPortId) {
    const released = await releaseResource(ops, state, "port", previousOwnPortId, "promote-old-own-port");
    if (!released) state.addEvent({ machineId: target.id, kind: "promote.old-port-release-pending", data: { portId: previousOwnPortId } });
  }
  return { machine: updatedTarget, writerId: target.id, previousWriter: updatedOld };
}

export function assertResettable(state: State, id: string): MachineRecord {
  const m = mustMachine(state, id);
  assertBranchNotWriter(state, m, "reset");
  if (m.status === "creating" || m.status === "promoting" || m.status === "deleting") {
    throw new OffshootError("wrong-state", `${m.name} is ${m.status}; wait for the current operation to finish`, 409);
  }
  const kids = childrenOf(state, id);
  if (kids.length > 0) {
    throw new OffshootError("has-children", `${m.name} has branches forked from it (${kids.map((k) => k.id).join(", ")}); delete them first`, 409);
  }
  if (!m.originPointId) throw new OffshootError("no-origin-point", `${m.name} has no origin point to reset from`, 409);
  return m;
}

export async function resetBranch(deps: ForkDeps, id: string): Promise<MachineRecord> {
  const { ops, state } = deps;
  assertStateNotBlocked(state);
  const m = assertResettable(state, id);
  const originPointId = m.originPointId!;

  // Preflight the origin point before touching the running branch: a missing or unready point leaves it usable.
  let point: VxPoint;
  try {
    point = await ops.getPoint(originPointId);
  } catch (e) {
    state.addEvent({ machineId: id, kind: "branch.reset.failed", data: { code: "origin-point-missing", message: (e as Error).message } });
    throw new OffshootError("origin-point-missing", `origin point ${originPointId} is not available: ${(e as Error).message}`, 409);
  }
  if (!point.ready) {
    state.addEvent({ machineId: id, kind: "branch.reset.failed", data: { code: "point-not-ready", message: `origin point ${point.id} is not ready` } });
    throw new OffshootError("point-not-ready", `origin point ${point.id} is not ready`, 409);
  }

  state.addEvent({ machineId: id, kind: "branch.reset.started", data: { originPointId } });
  const release = await releaseResources(ops, state, m, { removeOriginPoint: false, reason: "reset" });
  if (!release.ok) {
    const message = `reset-release-pending: ${release.failed.length} pending release(s)`;
    state.updateMachine(id, { status: "failed", error: message });
    state.addEvent({ machineId: id, kind: "branch.reset.failed", data: { code: "reset-release-pending", failed: release.failed } });
    throw new OffshootError("reset-release-pending", `could not release the branch's old resources (${release.failed.length} pending); cleanup is queued`, 502);
  }

  try {
    state.updateMachine(id, {
      status: "creating",
      machineId: null,
      bootDiskId: null,
      dataDiskId: null,
      networkId: null,
      portId: null,
      port: null,
      address: null,
      timings: null,
      error: null,
      readyAt: null,
      hibernatedAt: null,
      witnessBranchToken: null,
    });

    const started = performance.now();
    const timings: Timings = { captureMs: 0 };
    const updated = await materializeFromPoint(deps, id, point, timings, started);
    state.addEvent({ machineId: id, kind: "branch.reset", data: { originPointId: point.id, timings } });
    return updated;
  } catch (e) {
    const err = asOffshootError(e);
    const row = state.updateMachine(id, { status: "failed", error: `${err.code}: ${err.message}`.slice(0, 1000) });
    state.addEvent({ machineId: id, kind: "branch.reset.failed", data: { code: err.code, message: err.message } });
    if (row) {
      const rel = await releaseResources(ops, state, row, { removeOriginPoint: false, reason: "reset-failed" });
      if (!rel.ok) state.addEvent({ machineId: id, kind: "reset.cleanup.pending", data: { failed: rel.failed } });
    }
    throw err;
  }
}

export async function deleteBranch(deps: ForkDeps, id: string): Promise<void> {
  const { ops, state } = deps;
  assertStateNotBlocked(state);
  const m = mustMachine(state, id);
  assertBranchNotWriter(state, m, "be deleted");
  if (m.status === "creating" || m.status === "promoting" || m.status === "deleting") {
    throw new OffshootError("wrong-state", `${m.name} is ${m.status}; wait for the current operation to finish`, 409);
  }
  const kids = childrenOf(state, id);
  if (kids.length > 0) {
    throw new OffshootError("has-children", `${m.name} has branches forked from it (${kids.map((k) => k.id).join(", ")}); delete them first`, 409);
  }
  state.updateMachine(id, { status: "deleting" });
  state.addEvent({ machineId: id, kind: "branch.delete.started" });
  const rel = await releaseResources(ops, state, m, { removeOriginPoint: true, reason: "delete" });
  if (!rel.ok) {
    const message = `delete-incomplete: ${rel.failed.length} pending release(s)`;
    state.updateMachine(id, { status: "failed", error: message });
    state.addEvent({ machineId: id, kind: "branch.delete.failed", data: { code: "delete-incomplete", failed: rel.failed } });
    throw new OffshootError("delete-incomplete", `could not release ${rel.failed.length} resource(s); the row was kept so cleanup can be retried`, 502);
  }
  state.deleteMachine(id);
  state.addEvent({ machineId: id, kind: "branch.deleted" });
}

export interface ReconcileResult {
  checked: number;
  markedFailed: number;
  writerOk: boolean;
  writerBlocked?: string;
  released: number;
  pendingReleases: number;
}

interface PromoteIntent {
  targetId: string;
  oldWriterId: string;
  writerPortId: string;
  targetMachineId: string;
  oldWriterMachineId: string;
  freshPort: { id: string; port: number; address: string };
}

/** Verifies that the stable writer port actually targets the recorded local writer; completes/clears an interrupted promotion intent; otherwise blocks mutations with a reason. */
export async function verifyWriter(deps: Pick<ForkDeps, "ops" | "state">): Promise<{ ok: boolean; blocked?: string }> {
  const { ops, state } = deps;
  const writerId = writerIdOf(state);
  const writerPortId = state.getSetting("writer_port_id");
  if (!writerId || !writerPortId) return { ok: true };
  const row = state.getMachine(writerId);
  if (!row) {
    const reason = `local writer ${writerId} has no machine row`;
    blockWriter(state, reason);
    return { ok: false, blocked: reason };
  }

  let port;
  try {
    port = await ops.getPort(writerPortId);
  } catch (e) {
    const reason = `cannot read the stable writer port ${writerPortId} from virtax: ${(e as Error).message}`;
    blockWriter(state, reason, row.id);
    return { ok: false, blocked: reason };
  }

  const intentRaw = state.getSetting("promote_intent");
  if (intentRaw) {
    let intent: PromoteIntent | null = null;
    try {
      intent = JSON.parse(intentRaw) as PromoteIntent;
    } catch {
      intent = null;
    }
    const liveTarget = port.to?.machineId;
    if (intent && liveTarget === intent.targetMachineId) {
      let fresh: Awaited<ReturnType<VirtaxOps["getPort"]>> | null = null;
      try {
        fresh = await ops.getPort(intent.freshPort.id);
      } catch {
        fresh = null;
      }
      const targetRow = state.getMachine(intent.targetId);
      const oldRow = state.getMachine(intent.oldWriterId);
      if (fresh && fresh.to?.machineId === intent.oldWriterMachineId && targetRow && oldRow) {
        state.commitPromotion({
          targetId: intent.targetId,
          oldWriterId: intent.oldWriterId,
          freshPort: intent.freshPort,
          promotedAt: new Date().toISOString(),
        });
        state.addEvent({ machineId: intent.targetId, kind: "promote.reconciled", data: { writerId: intent.targetId, writerPortId: intent.writerPortId } });
        return { ok: true };
      }
      const reason = `interrupted promotion: the stable writer port points at ${intent.targetId}, but the old writer's new port could not be verified`;
      blockWriter(state, reason, row.id);
      return { ok: false, blocked: reason };
    }
    if (intent && liveTarget === intent.oldWriterMachineId) {
      state.deleteSetting("promote_intent");
    } else if (intent) {
      const reason = `interrupted promotion: the stable writer port points at ${liveTarget ?? "nothing"}, intent expected ${intent.targetMachineId} or ${intent.oldWriterMachineId}`;
      blockWriter(state, reason, row.id);
      return { ok: false, blocked: reason };
    }
  }

  if (!port.to || port.to.machineId !== row.machineId) {
    const reason = `stable writer port ${writerPortId} points at ${port.to?.machineId ?? "nothing"}, local writer is ${row.id}`;
    blockWriter(state, reason, row.id);
    return { ok: false, blocked: reason };
  }
  state.deleteSetting("writer_blocked");
  state.setSetting("writer_verified_at", new Date().toISOString());
  return { ok: true };
}

export async function reconcile(deps: Pick<ForkDeps, "ops" | "state">): Promise<ReconcileResult> {
  const { ops, state } = deps;
  const [machines, ports, disks, points] = await Promise.all([
    ops.listMachines(),
    ops.listPorts(),
    ops.listDisks(),
    ops.listPoints(),
  ]);
  const machineById = new Map(machines.map((m) => [m.id, m]));
  const portById = new Map(ports.map((p) => [p.id, p]));
  const inventory: Inventory = {
    machines: new Set(machines.map((m) => m.id)),
    ports: new Set(ports.map((p) => p.id)),
    disks: new Set(disks.map((d) => d.id)),
    points: new Set(points.map((p) => p.id)),
  };
  let checked = 0;
  let markedFailed = 0;
  for (const row of state.listMachines()) {
    if (!row.machineId) continue;
    checked++;
    if (row.status === "failed" || row.status === "deleting") continue;
    const live = machineById.get(row.machineId);
    if (!live) {
      state.updateMachine(row.id, { status: "failed", error: `reconcile.missing: machine ${row.machineId} is not on the cluster` });
      state.addEvent({ machineId: row.id, kind: "reconcile.missing", data: { machineId: row.machineId } });
      markedFailed++;
      continue;
    }
    if (row.portId && !portById.has(row.portId)) {
      state.updateMachine(row.id, { status: "failed", error: `reconcile.missing-port: port ${row.portId} is not on the cluster` });
      state.addEvent({ machineId: row.id, kind: "reconcile.missing-port", data: { portId: row.portId } });
      markedFailed++;
      continue;
    }
    if (row.status === "running" && live.phase === "hibernated") {
      state.updateMachine(row.id, { status: "hibernated" });
    } else if (row.status === "hibernated" && live.phase === "running") {
      state.updateMachine(row.id, { status: "running" });
    }
  }

  // Retry journaled releases against live inventory, then finish interrupted deletes whose pending work is gone.
  const retry = await retryPendingReleases({ ops, state }, inventory);
  for (const row of state.listMachines()) {
    if (row.status === "deleting") {
      const rel = await releaseResources(ops, state, row, { removeOriginPoint: true, reason: "reconcile-delete" });
      if (rel.ok) {
        state.deleteMachine(row.id);
        state.addEvent({ machineId: row.id, kind: "branch.deleted", data: { reconciled: true } });
      } else {
        state.updateMachine(row.id, { status: "failed", error: `delete-incomplete: ${rel.failed.length} pending release(s)` });
        state.addEvent({ machineId: row.id, kind: "branch.delete.failed", data: { code: "delete-incomplete", failed: rel.failed } });
      }
      continue;
    }
    if (row.status === "failed" && (row.error ?? "").startsWith("delete-incomplete")) {
      const keys = new Set(resourcesOf(row, true).map((r) => `${r.kind}:${r.id}`));
      const remaining = state.listPendingReleases().filter((p) => keys.has(`${p.kind}:${p.resourceId}`));
      if (remaining.length === 0) {
        state.deleteMachine(row.id);
        state.addEvent({ machineId: row.id, kind: "branch.deleted", data: { reconciled: true } });
      }
    }
  }

  let writer: { ok: boolean; blocked?: string };
  try {
    writer = await verifyWriter({ ops, state });
  } catch (e) {
    const reason = `writer verification failed: ${(e as Error).message}`;
    blockWriter(state, reason, writerIdOf(state) ?? null);
    writer = { ok: false, blocked: reason };
  }
  return {
    checked,
    markedFailed,
    writerOk: writer.ok,
    writerBlocked: writer.blocked,
    released: retry.released,
    pendingReleases: state.listPendingReleases().length,
  };
}

export async function runChecks(deps: ForkDeps, id: string): Promise<ChecksResponse> {
  const { state, sql } = deps;
  const target = mustMachine(state, id);
  if (target.status !== "running" || !target.port || !target.machineId) {
    throw new OffshootError("not-running", `${target.name} is ${target.status}; checks need a running Postgres`, 409);
  }
  const expectedTotal = state.getSetting("expected_total");
  if (!expectedTotal) {
    throw new OffshootError("not-seeded", "the primary has not been seeded yet; run pnpm setup:primary", 409);
  }
  const provisionedStart = state.getSetting("primary_pg_started_at");
  if (!provisionedStart) throw new OffshootError("invalid-state", "primary_pg_started_at setting is missing", 500);

  const isWriter = target.isWriter || writerIdOf(state) === target.id;
  const canonicalWriterPort = Number(state.getSetting("writer_port"));
  const targetPort = isWriter && Number.isFinite(canonicalWriterPort) && canonicalWriterPort > 0 ? canonicalWriterPort : target.port;
  const facts = await readFacts(sql, targetPort);

  let writerFacts: { max_transfer_id: string } | null = null;
  const capturedParentMax = !isWriter ? target.parentMaxTransferId : null;
  const writerRowForChecks = state.getMachine(writerIdOf(state) ?? "");
  const writerPortForChecks = Number.isFinite(canonicalWriterPort) && canonicalWriterPort > 0 ? canonicalWriterPort : writerRowForChecks?.port;
  if (!isWriter && capturedParentMax) {
    writerFacts = { max_transfer_id: capturedParentMax };
  } else if (!isWriter && writerRowForChecks && writerRowForChecks.status === "running" && writerPortForChecks && writerRowForChecks.id !== target.id) {
    // Legacy branches (no captured parent boundary): fall back to the current writer boundary.
    try {
      writerFacts = { max_transfer_id: await readMaxTransferId(sql, writerPortForChecks) };
    } catch {
      writerFacts = null;
    }
  }

  const referenceStartedAt = isWriter ? provisionedStart : (target.parentPgStartedAt ?? "");
  const referenceStartedText = isWriter ? state.getSetting("primary_pg_started_text") : (target.parentPgStartedText ?? undefined);
  const checks: Check[] = buildChecks({
    target: facts,
    writer: writerFacts,
    expectedTotal,
    referenceStartedAt,
    referenceStartedText,
    referenceAvailable: isWriter ? true : !!target.parentPgStartedAt,
    isWriter,
    pointInTimeAgainst: capturedParentMax ? "parent" : "writer",
  });

  // Fixture divergence witness checks: pre-capture marker present, post-capture marker absent, unique branch token only here.
  if (!isWriter) {
    const pre = target.witnessPreToken;
    const post = target.witnessPostToken;
    const token = target.witnessBranchToken;
    if (pre && post && token) {
      const preOnBranch = await hasMarker(sql, target.port, pre);
      const postOnBranch = await hasMarker(sql, target.port, post);
      const tokenOnBranch = await hasMarker(sql, target.port, token);
      let parentChecked = false;
      let parentHasToken = true;
      const parent = target.parentId ? state.getMachine(target.parentId) : null;
      if (parent && parent.port && parent.status === "running") {
        try {
          await hasMarker(sql, parent.port, post);
          parentHasToken = await hasMarker(sql, parent.port, token);
          parentChecked = true;
        } catch {
          parentChecked = false;
        }
      }
      const allSiblings = state.listMachines().filter((m) => m.parentId === target.parentId && m.id !== target.id && m.kind === "branch");
      let siblingHits = 0;
      let siblingsChecked = 0;
      let siblingsSkipped = 0;
      for (const s of allSiblings) {
        if (s.status === "running" && s.port) {
          try {
            if (await hasMarker(sql, s.port, token)) siblingHits++;
            siblingsChecked++;
          } catch {
            siblingsSkipped++;
          }
        } else {
          siblingsSkipped++;
        }
      }
      checks.push({
        id: CHECKS.witnessPre,
        label: "Pre-capture marker present on branch",
        expected: `${pre.slice(0, 8)}… present`,
        actual: preOnBranch ? "present" : "absent",
        pass: preOnBranch,
        note: "committed on the parent before the point was captured",
      });
      checks.push({
        id: CHECKS.witnessPost,
        label: "Post-capture marker absent from branch",
        expected: `${post.slice(0, 8)}… absent`,
        actual: postOnBranch ? "present" : "absent",
        pass: !postOnBranch,
        note: "committed on the parent after capture while load continued",
      });
      checks.push({
        id: CHECKS.branchToken,
        label: "Branch token stays on the branch",
        expected: "on branch; absent on parent and siblings",
        actual: `branch ${tokenOnBranch ? "has token" : "MISSING"} · parent ${parentChecked ? (parentHasToken ? "HAS token" : "absent") : "unavailable"} · siblings ${siblingHits} present / ${siblingsChecked} checked${siblingsSkipped ? ` (${siblingsSkipped} not running)` : ""}`,
        pass: tokenOnBranch && parentChecked && !parentHasToken && siblingHits === 0,
        note: `token ${token.slice(0, 8)}… unique per fork; reset issues a new token`,
      });
    } else {
      checks.push({
        id: CHECKS.divergenceWitness,
        label: "Divergence witness recorded",
        expected: "pre, post and branch markers",
        actual: "unproven — no witness recorded",
        pass: false,
        note: "fixture-only verification; fork this branch again (or reset it) on a database with the offshoot_marker table",
      });
    }
  }
  return { machineId: id, at: new Date().toISOString(), checks };
}

/** Used only by scripts/tests that need the primary name. */
export { primaryMachineName };
