import {
  connect,
  VirtaxError,
  type Client as SdkClient,
  type Disk,
  type DiskId,
  type MachineId,
  type NetworkId,
  type OciImage,
  type OciMachine,
  type OciPoint,
  type OciResume,
  type Point,
  type PortId,
  type PublicPort,
  type SecretStore,
  type StoreId,
} from "virtax";
import { OffshootError, VirtaxCallError } from "../errors.ts";
import { LABELS } from "./names.ts";

export interface VxNetwork {
  id: string;
  name?: string;
  raw?: unknown;
}
export interface VxImage {
  diskId: string;
  reference?: string;
  raw?: unknown;
}
export interface VxDisk {
  id: string;
  name?: string;
  raw?: unknown;
}
export interface VxMachine {
  id: string;
  name?: string;
  phase: string;
  kind?: string;
  worker?: string;
  raw?: unknown;
}
export interface VxPoint {
  id: string;
  name?: string;
  ready?: boolean;
  disks: Record<string, string>;
  raw?: unknown;
}
export interface VxPort {
  id: string;
  name?: string;
  address: string;
  port: number;
  range?: string;
  to?: { machineId: string; net: string; port: number };
}
export interface VxSecretStore {
  id: string;
  name?: string;
  secrets?: readonly string[];
}
export interface VxExecResult {
  code: number;
  output: string;
  errors: string;
}
export interface VxClusterInfo {
  build: string;
  rules?: number;
  nodes: number;
  workers: number;
}

export interface CreateMachineFromImageInput {
  name: string;
  image: VxImage;
  cpus: number;
  memory: number;
  most?: { cpus: number; memory: number };
  env: Record<string, string | { store: string; name: string }>;
  dataDisk: VxDisk;
  dataMountAt: string;
  network: VxNetwork;
  whenItEnds: "restart-on-failure";
}

export interface CreateMachineFromPointInput {
  name: string;
  point: VxPoint;
  bootDisk: VxDisk;
  dataDisk: VxDisk;
  dataMountAt: string;
  network: VxNetwork;
}

export interface VirtaxOps {
  ensureNetwork(name: string): Promise<VxNetwork>;
  ensureSecretStore(name: string, secrets: Record<string, string>): Promise<VxSecretStore>;
  createOciImage(reference: string, name: string): Promise<VxImage>;
  createDataDisk(name: string, sizeBytes: number): Promise<VxDisk>;
  createMachineFromImage(input: CreateMachineFromImageInput): Promise<VxMachine>;
  createMachineFromPoint(input: CreateMachineFromPointInput): Promise<VxMachine>;
  waitRunning(machineId: string, timeoutMs: number): Promise<VxMachine>;
  getMachine(machineId: string): Promise<VxMachine>;
  listMachines(): Promise<VxMachine[]>;
  listDisks(): Promise<VxDisk[]>;
  capture(machineId: string, name: string): Promise<VxPoint>;
  copyDisk(diskId: string, name: string): Promise<VxDisk>;
  allocatePort(input: { range: string; machineId: string; net: string; port: number; name: string }): Promise<VxPort>;
  pointPort(portId: string, target: { machineId: string; net: string; port: number }): Promise<VxPort>;
  releasePort(portId: string): Promise<void>;
  getPort(portId: string): Promise<VxPort>;
  listPorts(): Promise<VxPort[]>;
  listPoints(): Promise<VxPoint[]>;
  getPoint(pointId: string): Promise<VxPoint>;
  hibernate(machineId: string, waitMs?: number): Promise<VxMachine>;
  wake(machineId: string, waitMs?: number): Promise<VxMachine>;
  removeMachine(machineId: string): Promise<void>;
  removePoint(pointId: string): Promise<void>;
  removeDisk(diskId: string): Promise<void>;
  removeNetwork(networkId: string): Promise<void>;
  removeSecretStore(storeId: string): Promise<void>;
  exec(machineId: string, command: string[], opts?: { user?: string; timeoutMs?: number }): Promise<VxExecResult>;
  clusterInfo(): Promise<VxClusterInfo>;
  close(): Promise<void>;
}

function mapMachine(m: OciMachine | ReturnType<never> | { id: string; name?: string; phase: string; kind?: string }): VxMachine {
  const raw = m as unknown as { id: string; name?: string; phase: string; kind?: string; worker?: string; on?: string };
  return { id: raw.id, name: raw.name, phase: raw.phase, kind: raw.kind, worker: raw.worker ?? raw.on, raw: m };
}

function mapPoint(p: Point): VxPoint {
  return { id: p.id, name: p.name, ready: p.ready, disks: { ...p.disks }, raw: p };
}

function mapPort(p: PublicPort): VxPort {
  const to = p.to as { machine?: string; net?: string; port?: number } | undefined;
  return {
    id: p.id,
    name: p.name,
    address: p.address,
    port: p.port,
    range: p.range,
    to: to?.machine ? { machineId: to.machine, net: to.net ?? "", port: to.port ?? 0 } : undefined,
  };
}

function mapImage(img: OciImage): VxImage {
  return { diskId: img.disk, reference: img.reference, raw: img };
}

export function wrapVirtaxError(e: unknown): never {
  if (e instanceof OffshootError) throw e;
  if (e instanceof VirtaxError) throw new VirtaxCallError(e.failure.code, e.failure.message, e.failure.class);
  if (e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError")) {
    throw new OffshootError("timeout", e.message || "operation timed out", 504);
  }
  throw new OffshootError("virtax-unknown", (e as Error)?.message ?? String(e), 502);
}

export async function connectVirtax(options: { endpoint?: string; apiKey?: string } = {}): Promise<SdkClient> {
  try {
    const endpoint = options.endpoint ?? process.env.VIRTAX_API;
    const apiKey = options.apiKey ?? process.env.VIRTAX_API_KEY;
    if (!endpoint || !apiKey) throw new OffshootError("not-configured", "VIRTAX_API and VIRTAX_API_KEY are required", 503);
    return await connect({ endpoint, apiKey });
  } catch (e) {
    wrapVirtaxError(e);
  }
}

export function createVirtaxOps(client: SdkClient): VirtaxOps {
  const wrap = async <T>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (e) {
      wrapVirtaxError(e);
    }
  };

  const ignoreMissing = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch (e) {
      if (e instanceof VirtaxError && e.failure.class === "missing") return;
      wrapVirtaxError(e);
    }
  };

  return {
    async ensureNetwork(name) {
      return wrap(async () => {
        const found = (await client.network.list()).find((n) => n.name === name);
        if (found) return { id: found.id, name: found.name, raw: found };
        const created = await client.network.create({ name, labels: LABELS });
        return { id: created.id, name: created.name, raw: created };
      });
    },

    async ensureSecretStore(name, secrets) {
      return wrap(async () => {
        const found = (await client.secret.listStores()).find((s) => s.name === name);
        if (found) {
          const updated = await client.secret.setAll(found.id, secrets);
          return { id: updated.id, name: updated.name, secrets: updated.secrets };
        }
        const created = await client.secret.createStore({ name, secrets, labels: LABELS });
        return { id: created.id, name: created.name, secrets: created.secrets };
      });
    },

    async createOciImage(reference, name) {
      return wrap(async () => mapImage(await client.image.oci(reference, { name, labels: LABELS })));
    },

    async createDataDisk(name, sizeBytes) {
      return wrap(async () => {
        const d: Disk = await client.disk.create({ name, size: sizeBytes, labels: LABELS }, { wait: true });
        return { id: d.id, name: d.name, raw: d };
      });
    },

    async createMachineFromImage(input) {
      return wrap(async () => {
        const { device } = client.machine;
        const img = input.image.raw as OciImage;
        if (!img) throw new OffshootError("invalid-state", "image raw object missing", 500);
        const m = await client.machine.create({
          name: input.name,
          from: img,
          cpus: input.cpus,
          memory: input.memory,
          most: input.most,
          whenItEnds: input.whenItEnds,
          env: input.env as never,
          devices: [
            device.block({ name: "data", disk: input.dataDisk.id as DiskId, mountAt: input.dataMountAt }),
            device.net({ name: "eth0", network: input.network.id as NetworkId }),
          ],
          labels: LABELS,
        });
        return mapMachine(m);
      });
    },

    async createMachineFromPoint(input) {
      return wrap(async () => {
        const { device } = client.machine;
        const point = input.point.raw as OciPoint;
        if (!point) throw new OffshootError("invalid-state", "point raw object missing", 500);
        const resume: OciResume = await client.image.point(point, { disk: input.bootDisk.id as DiskId });
        const m = await client.machine.create({
          name: input.name,
          from: resume,
          devices: [
            device.block({ name: "data", disk: input.dataDisk.id as DiskId, mountAt: input.dataMountAt }),
            device.net({ name: "eth0", network: input.network.id as NetworkId }),
          ],
          labels: LABELS,
        });
        return mapMachine(m);
      });
    },

    async waitRunning(machineId, timeoutMs) {
      return wrap(async () => {
        try {
          const m = await client.machine.until(machineId as MachineId, "running", { signal: AbortSignal.timeout(timeoutMs) });
          return mapMachine(m);
        } catch (e) {
          if (e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError")) {
            throw new OffshootError("fork-not-ready", `machine ${machineId} did not reach running within ${timeoutMs} ms`, 504);
          }
          throw e;
        }
      });
    },

    async getMachine(machineId) {
      return wrap(async () => mapMachine(await client.machine.get(machineId as MachineId)));
    },

    async listMachines() {
      return wrap(async () => (await client.machine.list()).map((m) => mapMachine(m)));
    },

    async capture(machineId, name) {
      return wrap(async () => {
        const p = await client.machine.capture(machineId as MachineId, { name, labels: LABELS }, { wait: true });
        return mapPoint(p);
      });
    },

    async listDisks() {
      return wrap(async () => (await client.disk.list()).map((d) => ({ id: d.id, name: d.name, raw: d })));
    },

    async copyDisk(diskId, name) {
      return wrap(async () => {
        let lastError: unknown;
        for (let attempt = 0; attempt < 10; attempt++) {
          try {
            const d: Disk = await client.disk.copy(diskId as DiskId, { name, labels: LABELS }, { wait: true });
            return { id: d.id, name: d.name, raw: d };
          } catch (e) {
            lastError = e;
            if (e instanceof VirtaxError && e.failure.code === "disk-not-let-go") {
              await new Promise((r) => setTimeout(r, 500));
              continue;
            }
            throw e;
          }
        }
        throw lastError;
      });
    },

    async allocatePort(input) {
      return wrap(async () => {
        const p = await client.port.allocate({
          range: input.range,
          protocol: "tcp",
          to: { machine: input.machineId as MachineId, net: input.net, port: input.port },
          name: input.name,
          labels: LABELS,
        });
        return mapPort(p);
      });
    },

    async pointPort(portId, target) {
      return wrap(async () => {
        const p = await client.port.point(portId as PortId, {
          machine: target.machineId as MachineId,
          net: target.net,
          port: target.port,
        });
        return mapPort(p);
      });
    },

    async releasePort(portId) {
      await ignoreMissing(() => client.port.release(portId as PortId));
    },

    async getPort(portId) {
      return wrap(async () => mapPort(await client.port.get(portId as PortId)));
    },

    async listPorts() {
      return wrap(async () => (await client.port.list()).map(mapPort));
    },

    async listPoints() {
      return wrap(async () => (await client.point.list()).map(mapPoint));
    },

    async getPoint(pointId) {
      return wrap(async () => mapPoint(await client.point.get(pointId as never)));
    },

    async hibernate(machineId, waitMs = 60_000) {
      return wrap(async () => {
        await client.machine.hibernate(machineId as MachineId);
        const m = await client.machine.until(machineId as MachineId, "hibernated", { signal: AbortSignal.timeout(waitMs) });
        return mapMachine(m);
      });
    },

    async wake(machineId, waitMs = 60_000) {
      return wrap(async () => {
        await client.machine.wake(machineId as MachineId);
        const m = await client.machine.until(machineId as MachineId, "running", { signal: AbortSignal.timeout(waitMs) });
        return mapMachine(m);
      });
    },

    async removeMachine(machineId) {
      await wrap(async () => {
        try {
          await client.machine.stop(machineId as MachineId, { force: true });
          await client.machine.until(machineId as MachineId, "stopped", { signal: AbortSignal.timeout(30_000) });
        } catch (e) {
          if (e instanceof VirtaxError && (e.failure.code === "no-such-machine" || e.failure.code === "wrong-phase" || e.failure.class === "missing")) {
            // already stopped/removed
          } else if (!(e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError"))) {
            // stop may fail while the worker is finishing; still try remove below
            if (e instanceof VirtaxError && e.failure.code === "no-such-machine") return;
          }
        }
        try {
          await client.machine.remove(machineId as MachineId, { disks: "all" });
        } catch (e) {
          if (e instanceof VirtaxError && e.failure.class === "missing") return;
          throw e;
        }
      });
    },

    async removePoint(pointId) {
      await ignoreMissing(() => client.point.remove(pointId as never));
    },

    async removeDisk(diskId) {
      await ignoreMissing(() => client.disk.remove(diskId as DiskId));
    },

    async removeNetwork(networkId) {
      await ignoreMissing(() => client.network.remove(networkId as NetworkId));
    },

    async removeSecretStore(storeId) {
      await ignoreMissing(() => client.secret.removeStore(storeId as StoreId));
    },

    async exec(machineId, command, opts = {}) {
      return wrap(async () => {
        const res = await client.machine.exec(machineId as MachineId, command, {
          user: opts.user,
          timeout: opts.timeoutMs ? Math.ceil(opts.timeoutMs / 1000) : undefined,
        });
        const dec = new TextDecoder();
        return { code: res.code, output: dec.decode(res.output), errors: dec.decode(res.errors) };
      });
    },

    async clusterInfo() {
      return wrap(async () => {
        const [version, nodes] = await Promise.all([client.cluster.version(), client.node.list()]);
        return {
          build: version.build,
          rules: version.rules,
          nodes: nodes.length,
          workers: nodes.filter((n) => n.kind === "worker").length,
        };
      });
    },

    async close() {
      await client.close().catch(() => {});
    },
  };
}
