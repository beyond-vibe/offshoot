import { GiB } from "virtax";
import type { Config } from "../config.ts";
import { ensurePgPassword } from "../config.ts";
import { OffshootError } from "../errors.ts";
import type { State, MachineRecord } from "../state.ts";
import { readStartTime, type SqlOps } from "../services/checks.ts";
import {
  NETWORK_BRANCHES,
  NETWORK_PRIMARY,
  PGDATA,
  PGDATA_MOUNT,
  PG_DB,
  PG_PORT,
  POSTGRES_IMAGE,
  SECRET_PASSWORD_NAME,
  SECRET_STORE_NAME,
} from "../../../shared/src/constants.ts";
import type { VirtaxOps } from "./client.ts";
import { primaryMachineName } from "./names.ts";

export interface ProvisionDeps {
  ops: VirtaxOps;
  state: State;
  config: Config;
  sql: SqlOps;
  now?: () => Date;
}

export const PRIMARY_CPUS = 2;
export const PRIMARY_MEMORY_BYTES = GiB(2);
export const PRIMARY_MOST = { cpus: 4, memory: GiB(4) };
export const PRIMARY_DATA_DISK_BYTES = GiB(10);

export async function provisionPrimary(deps: ProvisionDeps): Promise<{ machine: MachineRecord; created: boolean }> {
  const { ops, state, config, sql } = deps;
  const now = (deps.now ?? (() => new Date()))().toISOString();

  const existing = state.getMachine("primary");
  if (existing) {
    if (!existing.machineId) throw new OffshootError("primary-unhealthy", "primary row has no machine id", 409);
    try {
      const m = await ops.getMachine(existing.machineId);
      if (m.phase === "running" || m.phase === "paused") {
        const currentWriterId = state.getSetting("writer_machine_id") ?? state.getWriter()?.id;
        if (!currentWriterId) {
          state.setWriter("primary");
          state.setSetting("writer_machine_id", "primary");
        }
        // Never move the writer back to primary here: promotion and reconcile own the writer pointer.
        return { machine: state.getMachine("primary") ?? existing, created: false };
      }
    } catch {
      /* fall through to the error below */
    }
    throw new OffshootError(
      "primary-unhealthy",
      "the primary row exists but its virtax machine is missing or not running; inspect with vx machine list before retrying",
      409,
    );
  }

  const untracked = (await ops.listMachines()).find((m) => m.name === primaryMachineName());
  if (untracked) {
    throw new OffshootError(
      "primary-untracked",
      `a virtax machine named ${untracked.name} exists without a state row (${untracked.id}); remove it with vx before retrying`,
      409,
    );
  }

  const pgPassword = ensurePgPassword(config);
  const primaryNet = await ops.ensureNetwork(NETWORK_PRIMARY);
  const branchNet = await ops.ensureNetwork(NETWORK_BRANCHES);
  const store = await ops.ensureSecretStore(SECRET_STORE_NAME, { [SECRET_PASSWORD_NAME]: pgPassword });

  let imageDiskId: string | undefined;
  let dataDiskId: string | undefined;
  let machineId: string | undefined;
  let portId: string | undefined;
  let rowInserted = false;

  try {
    const image = await ops.createOciImage(POSTGRES_IMAGE, `${primaryMachineName()}-boot`);
    imageDiskId = image.diskId;
    const dataDisk = await ops.createDataDisk(`${primaryMachineName()}-data`, PRIMARY_DATA_DISK_BYTES);
    dataDiskId = dataDisk.id;

    const machine = await ops.createMachineFromImage({
      name: primaryMachineName(),
      image,
      cpus: PRIMARY_CPUS,
      memory: PRIMARY_MEMORY_BYTES,
      most: PRIMARY_MOST,
      whenItEnds: "restart-on-failure",
      env: {
        POSTGRES_PASSWORD: { store: store.id, name: SECRET_PASSWORD_NAME },
        POSTGRES_DB: PG_DB,
        PGDATA,
      },
      dataDisk,
      dataMountAt: PGDATA_MOUNT,
      network: primaryNet,
    });
    machineId = machine.id;

    state.insertMachine({
      id: "primary",
      kind: "primary",
      name: primaryMachineName(),
      parentId: null,
      machineId,
      bootDiskId: image.diskId,
      dataDiskId: dataDisk.id,
      networkId: primaryNet.id,
      status: "creating",
      isWriter: true,
      createdAt: now,
    });
    rowInserted = true;

    await ops.waitRunning(machine.id, 60_000);
    const port = await ops.allocatePort({
      range: config.portRange,
      machineId: machine.id,
      net: "eth0",
      port: PG_PORT,
      name: `${primaryMachineName()}-port`,
    });
    portId = port.id;

    await sql.waitReady(port.port, 60_000);
    const start = await readStartTime(sql, port.port);

    state.setSetting("network_primary_id", primaryNet.id);
    state.setSetting("network_branches_id", branchNet.id);
    state.setSetting("secret_store_id", store.id);
    state.setSetting("port_range", config.portRange);
    state.setSetting("writer_machine_id", "primary");
    state.setSetting("writer_port_id", port.id);
    state.setSetting("writer_port", String(port.port));
    state.setSetting("writer_address", port.address);
    state.setSetting("primary_pg_started_at", start.epoch);
    state.setSetting("primary_pg_started_text", start.started);

    const updated = state.updateMachine("primary", {
      status: "running",
      portId: port.id,
      port: port.port,
      address: port.address,
      readyAt: new Date().toISOString(),
      error: null,
    });
    if (!updated) throw new OffshootError("state-error", "primary row disappeared", 500);
    return { machine: updated, created: true };
  } catch (e) {
    if (process.env.OFFSHOOT_DEBUG_KEEP === "1") {
      console.error(`[debug] keeping failed primary resources: machine=${machineId} portId=${portId} port=${state.getMachine("primary")?.port}`);
      if (rowInserted) state.updateMachine("primary", { status: "failed", error: (e as Error).message.slice(0, 1000) });
      throw e;
    }
    if (portId) await ops.releasePort(portId).catch(() => {});
    if (machineId) await ops.removeMachine(machineId).catch(() => {});
    if (dataDiskId) await ops.removeDisk(dataDiskId).catch(() => {});
    if (imageDiskId) await ops.removeDisk(imageDiskId).catch(() => {});
    if (rowInserted) {
      state.updateMachine("primary", { status: "failed", error: (e as Error).message.slice(0, 1000) });
      state.deleteMachine("primary");
    }
    throw e;
  }
}
