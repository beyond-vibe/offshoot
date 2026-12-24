import type {
  CreateMachineFromImageInput,
  CreateMachineFromPointInput,
  VirtaxOps,
  VxClusterInfo,
  VxDisk,
  VxExecResult,
  VxImage,
  VxMachine,
  VxNetwork,
  VxPoint,
  VxPort,
  VxSecretStore,
} from "../../src/virtax/client.ts";
import type { SqlExecution, SqlOps } from "../../src/services/checks.ts";

export type FakeFailure = { when: string; error: Error; once?: boolean };

export class FakeOps implements VirtaxOps {
  calls: string[] = [];
  failOn: FakeFailure[] = [];
  networks = new Map<string, VxNetwork>();
  stores = new Map<string, VxSecretStore>();
  images: VxImage[] = [];
  disks = new Map<string, VxDisk>();
  machines = new Map<string, VxMachine>();
  points = new Map<string, VxPoint>();
  ports = new Map<string, VxPort>();
  removed: string[] = [];
  portTargets = new Map<string, string>();
  private seq = 0;

  private check(when: string): void {
    const i = this.failOn.findIndex((f) => f.when === when);
    if (i >= 0) {
      const f = this.failOn[i]!;
      if (f.once) this.failOn.splice(i, 1);
      throw f.error;
    }
  }

  async ensureNetwork(name: string): Promise<VxNetwork> {
    this.calls.push(`ensureNetwork:${name}`);
    for (const n of this.networks.values()) if (n.name === name) return n;
    const n: VxNetwork = { id: `net_${++this.seq}`, name };
    this.networks.set(n.id, n);
    return n;
  }

  async ensureSecretStore(name: string, secrets: Record<string, string>): Promise<VxSecretStore> {
    this.calls.push(`ensureSecretStore:${name}`);
    for (const s of this.stores.values()) if (s.name === name) return s;
    const s: VxSecretStore = { id: `sto_${++this.seq}`, name, secrets: Object.keys(secrets) };
    this.stores.set(s.id, s);
    return s;
  }

  async createOciImage(reference: string, name: string): Promise<VxImage> {
    this.calls.push(`createOciImage:${reference}`);
    const d: VxDisk = { id: `dsk_${++this.seq}`, name };
    this.disks.set(d.id, d);
    const img: VxImage = { diskId: d.id, reference, raw: { disk: d.id } };
    this.images.push(img);
    return img;
  }

  async createDataDisk(name: string, _sizeBytes: number): Promise<VxDisk> {
    this.calls.push(`createDataDisk:${name}`);
    const d: VxDisk = { id: `dsk_${++this.seq}`, name };
    this.disks.set(d.id, d);
    return d;
  }

  async createMachineFromImage(input: CreateMachineFromImageInput): Promise<VxMachine> {
    this.calls.push(`createMachineFromImage:${input.name}`);
    const m: VxMachine = { id: `mch_${++this.seq}`, name: input.name, phase: "stopped", kind: "oci", worker: "worker-0" };
    this.machines.set(m.id, m);
    return m;
  }

  async createMachineFromPoint(input: CreateMachineFromPointInput): Promise<VxMachine> {
    this.calls.push(`createMachineFromPoint:${input.name}:${input.network.name ?? input.network.id}`);
    const m: VxMachine = { id: `mch_${++this.seq}`, name: input.name, phase: "stopped", kind: "oci", worker: "worker-0" };
    this.machines.set(m.id, m);
    return m;
  }

  async waitRunning(machineId: string, _timeoutMs: number): Promise<VxMachine> {
    this.calls.push(`waitRunning:${machineId}`);
    this.check("waitRunning");
    const m = this.machines.get(machineId);
    if (!m) throw new Error(`no machine ${machineId}`);
    m.phase = "running";
    return m;
  }

  async getMachine(machineId: string): Promise<VxMachine> {
    const m = this.machines.get(machineId);
    if (!m) throw new Error(`no machine ${machineId}`);
    return m;
  }

  async listMachines(): Promise<VxMachine[]> {
    return [...this.machines.values()];
  }

  async listDisks(): Promise<VxDisk[]> {
    return [...this.disks.values()];
  }

  async capture(machineId: string, name: string): Promise<VxPoint> {
    this.calls.push(`capture:${machineId}`);
    this.check("capture");
    const p: VxPoint = {
      id: `pnt_${++this.seq}`,
      name,
      ready: true,
      disks: { boot: `dsk_frozen_boot_${this.seq}`, data: `dsk_frozen_data_${this.seq}` },
      raw: { fakePoint: true },
    };
    this.points.set(p.id, p);
    return p;
  }

  async copyDisk(diskId: string, name: string): Promise<VxDisk> {
    this.calls.push(`copyDisk:${diskId}`);
    this.check("copyDisk:" + diskId);
    this.check("copyDisk");
    const d: VxDisk = { id: `dsk_${++this.seq}`, name };
    this.disks.set(d.id, d);
    return d;
  }

  async allocatePort(input: { range: string; machineId: string; net: string; port: number; name: string }): Promise<VxPort> {
    this.calls.push(`allocatePort:${input.machineId}`);
    this.check("allocatePort");
    this.check("allocatePort:" + input.machineId);
    const p: VxPort = {
      id: `prt_${++this.seq}`,
      name: input.name,
      address: "203.0.113.10",
      port: 31000 + this.seq,
      range: input.range,
      to: { machineId: input.machineId, net: input.net, port: input.port },
    };
    this.ports.set(p.id, p);
    this.portTargets.set(p.id, input.machineId);
    return p;
  }

  async pointPort(portId: string, target: { machineId: string; net: string; port: number }): Promise<VxPort> {
    this.calls.push(`pointPort:${portId}->${target.machineId}`);
    this.check("pointPort");
    const p = this.ports.get(portId);
    if (!p) throw new Error(`no port ${portId}`);
    p.to = { machineId: target.machineId, net: target.net, port: target.port };
    this.portTargets.set(portId, target.machineId);
    return p;
  }

  async releasePort(portId: string): Promise<void> {
    this.calls.push(`releasePort:${portId}`);
    this.check("releasePort:" + portId);
    this.check("releasePort");
    this.ports.delete(portId);
    this.removed.push(portId);
  }

  async getPort(portId: string): Promise<VxPort> {
    this.calls.push(`getPort:${portId}`);
    this.check("getPort");
    const p = this.ports.get(portId);
    if (!p) throw new Error(`no port ${portId}`);
    return p;
  }

  async listPorts(): Promise<VxPort[]> {
    return [...this.ports.values()];
  }

  async listPoints(): Promise<VxPoint[]> {
    return [...this.points.values()];
  }

  async getPoint(pointId: string): Promise<VxPoint> {
    const p = this.points.get(pointId);
    if (!p) throw new Error(`no point ${pointId}`);
    return p;
  }

  async hibernate(machineId: string, _waitMs?: number): Promise<VxMachine> {
    const m = this.machines.get(machineId);
    if (!m) throw new Error(`no machine ${machineId}`);
    m.phase = "hibernated";
    return m;
  }

  async wake(machineId: string, _waitMs?: number): Promise<VxMachine> {
    const m = this.machines.get(machineId);
    if (!m) throw new Error(`no machine ${machineId}`);
    m.phase = "running";
    return m;
  }

  async removeMachine(machineId: string): Promise<void> {
    this.calls.push(`removeMachine:${machineId}`);
    this.check("removeMachine:" + machineId);
    this.check("removeMachine");
    this.removed.push(machineId);
    this.machines.delete(machineId);
  }

  async removePoint(pointId: string): Promise<void> {
    this.calls.push(`removePoint:${pointId}`);
    this.check("removePoint:" + pointId);
    this.check("removePoint");
    this.points.delete(pointId);
    this.removed.push(pointId);
  }

  async removeDisk(diskId: string): Promise<void> {
    this.calls.push(`removeDisk:${diskId}`);
    this.check("removeDisk:" + diskId);
    this.check("removeDisk");
    this.disks.delete(diskId);
    this.removed.push(diskId);
  }

  async removeNetwork(networkId: string): Promise<void> {
    this.calls.push(`removeNetwork:${networkId}`);
    this.networks.delete(networkId);
  }

  async removeSecretStore(storeId: string): Promise<void> {
    this.calls.push(`removeSecretStore:${storeId}`);
    this.stores.delete(storeId);
  }

  async exec(_machineId: string, _command: string[], _opts?: { user?: string; timeoutMs?: number }): Promise<VxExecResult> {
    return { code: 0, output: "", errors: "" };
  }

  async clusterInfo(): Promise<VxClusterInfo> {
    return { build: "fake", rules: 9, nodes: 3, workers: 1 };
  }

  async close(): Promise<void> {}
}

export function fakeSql(overrides: Partial<SqlOps> = {}, ops?: FakeOps): SqlOps & { waited: number[]; markers: Map<string, string> } {
  const waited: number[] = [];
  const markers = new Map<string, string>();
  const machineAt = (port: number): string | undefined => {
    if (!ops) return undefined;
    for (const p of ops.ports.values()) if (p.port === port) return p.to?.machineId;
    return undefined;
  };
  return {
    waited,
    markers,
    waitReady: async (port: number) => {
      waited.push(port);
      if (overrides.waitReady) await overrides.waitReady(port, 0);
    },
    run: async (port: number, sql: string, timeoutMs: number): Promise<SqlExecution> => {
      if (overrides.run) return overrides.run(port, sql, timeoutMs);
      return { command: "SELECT", columns: [], rows: [], rowCount: 0 };
    },
    query: async <T extends Record<string, unknown>>(port: number, sql: string, params?: unknown[], timeoutMs?: number): Promise<T[]> => {
      // Default fake database has no offshoot_marker table (witness tests wrap this with FakeMarkerDb).
      if (sql.includes("INSERT INTO offshoot_marker")) {
        const err = new Error('relation "offshoot_marker" does not exist') as Error & { code?: string };
        err.code = "42P01";
        throw err;
      }
      // Machine marker routing shared by promotion tests: keyed by the machine the port currently targets.
      const marker = /^ALTER SYSTEM SET offshoot\.marker = '([0-9a-f]+)'$/.exec(sql);
      if (marker) {
        const machineId = machineAt(port);
        if (machineId) markers.set(machineId, marker[1]!);
        return [] as unknown as T[];
      }
      if (sql === "SELECT pg_reload_conf()") return [{ pg_reload_conf: true }] as unknown as T[];
      if (sql.includes("current_setting('offshoot.marker'")) {
        const machineId = machineAt(port);
        return [{ marker: machineId ? (markers.get(machineId) ?? "") : "" }] as unknown as T[];
      }
      if (overrides.query) return overrides.query<T>(port, sql, params, timeoutMs);
      return [
        {
          epoch: "1700000000",
          started: "2026-12-24T00:00:00Z",
          total: "1000000",
          accounts: 2,
          transfers: "0",
          events: "0",
          max_transfer_id: "0",
          orphans: "0",
          orphan_events: "0",
          duplicate_event_pairs: "0",
        },
      ] as unknown as T[];
    },
  };
}
