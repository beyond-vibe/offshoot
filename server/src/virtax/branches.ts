import type { MachineRecord, State } from "../state.ts";
import type { Config } from "../config.ts";
import { OffshootError } from "../errors.ts";
import type { SqlOps } from "../services/checks.ts";
import type { Timings } from "../../../shared/src/types.ts";
import {
  MAX_BRANCHES,
  NETWORK_BRANCHES,
  PGDATA_MOUNT,
  PG_PORT,
} from "../../../shared/src/constants.ts";
import type { VirtaxOps } from "./client.ts";
import { primaryMachineName, newBranchId, branchMachineName, branchBootDiskName, branchDataDiskName, branchPointName, branchPortName } from "./names.ts";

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
const nowIso = (deps: ForkDeps) => (deps.now ?? (() => new Date()))().toISOString();
const elapsed = (started: number) => Math.round(performance.now() - started);

export function activeBranchCount(state: State): number {
  return state.listMachines().filter((m) => m.kind === "branch" && ACTIVE_STATUSES.has(m.status)).length;
}

export async function forkBranch(deps: ForkDeps, options: ForkOptions = {}): Promise<MachineRecord> {
  const { ops, state, config, sql } = deps;
  const parentId = options.parentId ?? state.getWriter()?.id ?? state.getSetting("writer_machine_id");
  if (!parentId) throw new OffshootError("no-primary", "No primary database yet. Run pnpm setup:primary first.", 409);
  const parent = state.getMachine(parentId);
  if (!parent) throw new OffshootError("no-such-machine", `no machine ${parentId}`, 404);
  if (parent.status !== "running" || !parent.machineId) {
    throw new OffshootError("parent-not-running", `${parent.name} is ${parent.status}; fork from a running machine`, 409);
  }
  if (activeBranchCount(state) >= Math.min(config.maxBranches, MAX_BRANCHES)) {
    throw new OffshootError("branch-limit", `Branch limit ${Math.min(config.maxBranches, MAX_BRANCHES)} reached. Delete a branch first.`, 409);
  }

  const id = options.id ?? newBranchId((candidate) => !!state.getMachine(candidate));
  if (state.getMachine(id)) throw new OffshootError("branch-exists", `machine id ${id} already exists`, 409);
  const name = branchMachineName(id);
  const createdAt = nowIso(deps);
  state.insertMachine({
    id,
    kind: "branch",
    name,
    label: options.label ?? null,
    parentId: parent.id,
    status: "creating",
    createdAt,
  });
  state.addEvent({ machineId: id, kind: "fork.requested", data: { parentId: parent.id, label: options.label ?? null } });

  const started = performance.now();
  const timings: Timings = {};
  let pointId: string | undefined;
  let bootDiskId: string | undefined;
  let dataDiskId: string | undefined;
  let machineId: string | undefined;
  let portId: string | undefined;

  try {
    // 1. capture a point of the parent while it runs
    const capStart = performance.now();
    state.addEvent({ machineId: id, kind: "fork.capture.started", data: { parentId: parent.id } });
    const point = await ops.capture(parent.machineId, branchPointName(id));
    pointId = point.id;
    timings.captureMs = elapsed(capStart);
    state.updateMachine(id, { originPointId: point.id });
    state.addEvent({ machineId: id, kind: "fork.capture.done", data: { pointId: point.id, ms: timings.captureMs } });

    const frozenBoot = point.disks.boot;
    const frozenData = point.disks.data;
    if (!frozenBoot || !frozenData) {
      throw new OffshootError("point-missing-disks", "captured point does not list both boot and data disks", 500);
    }

    // 2. instant COW copies of both frozen disks
    const copyStart = performance.now();
    state.addEvent({ machineId: id, kind: "fork.copy.started" });
    const [bootCopy, dataCopy] = await Promise.all([
      ops.copyDisk(frozenBoot, branchBootDiskName(id)),
      ops.copyDisk(frozenData, branchDataDiskName(id)),
    ]);
    bootDiskId = bootCopy.id;
    dataDiskId = dataCopy.id;
    timings.copyMs = elapsed(copyStart);
    state.updateMachine(id, { bootDiskId, dataDiskId });
    state.addEvent({ machineId: id, kind: "fork.copy.done", data: { ms: timings.copyMs } });

    // 3. create the branch machine from the point on the isolated branch network, start it, allocate its port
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
    machineId = machine.id;
    state.updateMachine(id, { machineId: machine.id, networkId: network.id });

    const port = await ops.allocatePort({
      range: config.portRange,
      machineId: machine.id,
      net: "eth0",
      port: PG_PORT,
      name: branchPortName(id),
    });
    portId = port.id;
    state.updateMachine(id, { portId: port.id, port: port.port, address: port.address });

    await ops.waitRunning(machine.id, 60_000);
    timings.createMs = elapsed(createStart);
    state.addEvent({ machineId: id, kind: "fork.create.done", data: { ms: timings.createMs, machineId: machine.id } });

    // 4. wait for Postgres to accept queries on the branch's own port
    const readyStart = performance.now();
    await sql.waitReady(port.port, 30_000);
    timings.readyMs = elapsed(readyStart);
    timings.totalMs = elapsed(started);

    const updated = state.updateMachine(id, {
      status: "running",
      timings,
      readyAt: nowIso(deps),
      error: null,
    });
    state.addEvent({ machineId: id, kind: "fork.ready", data: { timings, machineId: machine.id, port: port.port } });
    if (!updated) throw new OffshootError("state-error", "branch row disappeared", 500);
    return updated;
  } catch (e) {
    const err = e instanceof OffshootError ? e : new OffshootError("virtax-unknown", (e as Error)?.message ?? String(e), 502);
    state.updateMachine(id, { status: "failed", error: `${err.code}: ${err.message}`.slice(0, 1000), timings });
    state.addEvent({ machineId: id, kind: "fork.failed", data: { code: err.code, message: err.message } });
    // best-effort compensation; the parent is never touched
    if (machineId) await ops.removeMachine(machineId).catch(() => {});
    if (portId) await ops.releasePort(portId).catch(() => {});
    if (pointId) await ops.removePoint(pointId).catch(() => {});
    if (bootDiskId) await ops.removeDisk(bootDiskId).catch(() => {});
    if (dataDiskId) await ops.removeDisk(dataDiskId).catch(() => {});
    throw err;
  }
}
