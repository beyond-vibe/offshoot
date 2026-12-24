/**
 * T22e: direct virtax SDK control. A raw capture -> disk copy -> machine -> port -> SELECT 1 sequence that
 * bypasses the Offshoot controller, its state, events and witness markers, timed on the same primary,
 * worker and port range as the product fork. Used by the deciding test to separate platform speed from
 * the controller layer; it is informational and never replaces a product run or a gate.
 */
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Client as PgClient } from "pg";
import { VirtaxError, type Client as SdkClient, type MachineId, type NetworkId, type OciPoint, type OciResume, type PointId } from "virtax";
import { NETWORK_BRANCHES, PG_PORT, PGDATA_MOUNT } from "../shared/src/constants.ts";
import type { EvidenceDirectControl, EvidenceDirectControlRun } from "../shared/src/types.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface SdkControlOptions {
  client: SdkClient;
  primaryMachineId: string;
  host: string;
  user: string;
  password: string;
  database: string;
  portRange: string;
  runs?: number;
  prefix?: string;
}

interface CleanupInput {
  client: SdkClient;
  machineId?: string;
  portId?: string;
  pointId?: string;
  bootId?: string;
  dataId?: string;
}

function missing(e: unknown): boolean {
  if (e instanceof VirtaxError) return e.failure.class === "missing" || /no-such|no such/.test(e.failure.code);
  return /no[- ]such|not found|missing/i.test((e as Error)?.message ?? String(e));
}

async function ignoreMissing(fn: () => Promise<unknown>): Promise<void> {
  try {
    await fn();
  } catch (e) {
    if (!missing(e)) throw e;
  }
}

async function cleanup(input: CleanupInput): Promise<void> {
  const { client } = input;
  if (input.portId) await ignoreMissing(() => client.port.release(input.portId as never)).catch((e) => console.warn(`[sdk-control] port release warning: ${(e as Error).message}`));
  if (input.machineId) {
    const id = input.machineId as MachineId;
    try {
      await client.machine.stop(id, { force: true });
      await client.machine.until(id, "stopped", { signal: AbortSignal.timeout(30_000) });
    } catch (e) {
      if (!missing(e) && !(e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError"))) throw e;
    }
    await ignoreMissing(() => client.machine.remove(id, { disks: "all" })).catch((e) => console.warn(`[sdk-control] machine remove warning: ${(e as Error).message}`));
  }
  for (const disk of [input.bootId, input.dataId]) {
    if (disk) await ignoreMissing(() => client.disk.remove(disk as never)).catch((e) => console.warn(`[sdk-control] disk remove warning: ${(e as Error).message}`));
  }
  if (input.pointId) await ignoreMissing(() => client.point.remove(input.pointId as PointId)).catch((e) => console.warn(`[sdk-control] point remove warning: ${(e as Error).message}`));
}

async function waitSelect1(host: string, port: number, user: string, password: string, database: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let last = "";
  for (;;) {
    const c = new PgClient({
      host,
      port,
      user,
      password,
      database,
      connectionTimeoutMillis: 3000,
      query_timeout: 5000,
    });
    try {
      await c.connect();
      await c.query("SELECT 1");
      await c.end().catch(() => {});
      return;
    } catch (e) {
      last = (e as Error).message;
      await c.end().catch(() => {});
      if (Date.now() >= deadline) throw new Error(`SELECT 1 through ${host}:${port} failed: ${last}`);
      await sleep(100);
    }
  }
}

function round(n: number): number {
  return Math.round(n);
}

export function summarizeControl(runs: EvidenceDirectControlRun[]): Pick<EvidenceDirectControl, "runs" | "minMs" | "medianMs" | "maxMs" | "failedRuns"> {
  const ok = runs.filter((r) => r.ok).map((r) => r.totalMs).sort((a, b) => a - b);
  const median = ok.length === 0 ? null : ok.length % 2 === 1 ? ok[(ok.length - 1) / 2]! : round((ok[ok.length / 2 - 1]! + ok[ok.length / 2]!) / 2);
  return {
    runs,
    minMs: ok.length ? ok[0]! : null,
    medianMs: median,
    maxMs: ok.length ? ok[ok.length - 1]! : null,
    failedRuns: runs.filter((r) => !r.ok).length,
  };
}

export async function runSdkControlRuns(options: SdkControlOptions): Promise<EvidenceDirectControl> {
  const { client, primaryMachineId } = options;
  const count = Math.max(1, options.runs ?? 5);
  const prefix = options.prefix ?? `offshoot-control-${Date.now().toString(36)}`;
  const nets = await client.network.list();
  let network = nets.find((n) => n.name === NETWORK_BRANCHES);
  if (!network) network = await client.network.create({ name: NETWORK_BRANCHES });

  const runs: EvidenceDirectControlRun[] = [];
  for (let i = 1; i <= count; i++) {
    const name = `${prefix}-${i}`;
    let pointId: string | undefined;
    let bootId: string | undefined;
    let dataId: string | undefined;
    let machineId: string | undefined;
    let portId: string | undefined;
    const phases = { captureMs: 0, copyMs: 0, createMs: 0, readyMs: 0 };
    const started = performance.now();
    try {
      const t0 = performance.now();
      const point: OciPoint = (await client.machine.capture(primaryMachineId as MachineId, { name: `${name}-point` }, { wait: true })) as OciPoint;
      phases.captureMs = round(performance.now() - t0);
      pointId = point.id;
      const bootSource = point.disks.boot;
      const dataSource = point.disks.data;
      if (!bootSource || !dataSource) throw new Error("captured point does not list both boot and data disks");

      const t1 = performance.now();
      const [bootCopy, dataCopy] = await Promise.all([
        client.disk.copy(bootSource, { name: `${name}-boot` }, { wait: true }),
        client.disk.copy(dataSource, { name: `${name}-data` }, { wait: true }),
      ]);
      phases.copyMs = round(performance.now() - t1);
      bootId = bootCopy.id;
      dataId = dataCopy.id;

      const t2 = performance.now();
      const resume: OciResume = await client.image.point(point, { disk: bootCopy.id });
      const { device } = client.machine;
      let machine;
      for (let attempt = 1; ; attempt++) {
        try {
          machine = await client.machine.create({
            name,
            from: resume,
            devices: [
              device.block({ name: "data", disk: dataCopy.id, mountAt: PGDATA_MOUNT }),
              device.net({ name: "eth0", network: network.id as NetworkId }),
            ],
          });
          break;
        } catch (e) {
          const msg = (e as Error)?.message ?? String(e);
          if (attempt < 5 && /room|capacity|exhausted|busy/i.test(msg)) {
            console.log(`[sdk-control] create retry ${attempt} after: ${msg}`);
            await sleep(1000);
            continue;
          }
          throw e;
        }
      }
      machineId = machine.id;
      const port = await client.port.allocate({
        range: options.portRange,
        protocol: "tcp",
        to: { machine: machine.id, net: "eth0", port: PG_PORT },
        name: `${name}-port`,
      });
      portId = port.id;
      await client.machine.until(machine.id, "running", { signal: AbortSignal.timeout(60_000) });
      phases.createMs = round(performance.now() - t2);

      const t3 = performance.now();
      await waitSelect1(options.host, port.port, options.user, options.password, options.database, 30_000);
      phases.readyMs = round(performance.now() - t3);

      const totalMs = round(performance.now() - started);
      runs.push({ run: i, ok: true, totalMs, phases });
      console.log(`[sdk-control] run ${i}/${count}: ${totalMs} ms ${JSON.stringify(phases)}`);
    } catch (e) {
      const totalMs = round(performance.now() - started);
      const error = (e as Error)?.message ?? String(e);
      runs.push({ run: i, ok: false, totalMs, phases, error });
      console.error(`[sdk-control] run ${i}/${count} FAILED after ${totalMs} ms: ${error}`);
    } finally {
      try {
        await cleanup({ client, machineId, portId, pointId, bootId, dataId });
      } catch (e) {
        console.warn(`[sdk-control] cleanup warning: ${(e as Error).message}`);
      }
    }
  }

  const summary = summarizeControl(runs);
  return {
    method:
      "Raw virtax SDK (connect): machine.capture(wait) -> two disk.copy(wait) -> image.point + machine.create -> port.allocate -> machine.until(running) -> pg SELECT 1; cleanup; bypasses controller state, events and witness markers; same primary, worker and port range as the product.",
    caveat:
      "Platform-only control, not a product run and not a gate. Control forks ran back-to-back in a dedicated 8-writer load session after the product forks and before the baselines, so they share the same warm point-capture state with no restore between runs. It separates virtax platform speed from the Offshoot controller layer; this is not a claim that the product is faster.",
    ...summary,
  };
}

async function cli(): Promise<void> {
  const { loadConfig, loadDotEnv, readSecrets } = await import("../server/src/config.ts");
  const { openDb } = await import("../server/src/db.ts");
  const { State } = await import("../server/src/state.ts");
  const { connectVirtax } = await import("../server/src/virtax/client.ts");
  const { startLoad } = await import("../server/src/services/load.ts");
  loadDotEnv();
  const config = loadConfig();
  if (!config.publicHost) throw new Error("OFFSHOOT_PUBLIC_HOST is not set");
  const password = readSecrets(config).pgPassword;
  if (!password) throw new Error("no Postgres password; run pnpm setup:primary first");
  const state = new State(openDb(config.dbPath));
  const writer = state.getWriter();
  const port = Number(state.getSetting("writer_port") ?? writer?.port);
  if (!writer?.machineId || !port) throw new Error("no running writer; run pnpm setup:primary first");
  state.close();
  const client = await connectVirtax({ endpoint: config.virtaxApi, apiKey: config.virtaxApiKey });
  const runsArg = process.argv.indexOf("--runs");
  const runs = runsArg >= 0 ? Number(process.argv[runsArg + 1]) : 5;
  const load = startLoad({ host: config.publicHost, port, user: config.pgUser, password, database: config.pgDb, concurrency: 8 });
  try {
    await sleep(3000);
    const control = await runSdkControlRuns({
      client,
      primaryMachineId: writer.machineId,
      host: config.publicHost,
      user: config.pgUser,
      password,
      database: config.pgDb,
      portRange: config.portRange,
      runs,
    });
    console.log(JSON.stringify(control, null, 2));
  } finally {
    await load.stop().catch(() => {});
    await client.close().catch(() => {});
  }
}

const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
  cli().catch((e) => {
    console.error(`[sdk-control] FAILED: ${(e as Error).message}`);
    process.exit(1);
  });
}
