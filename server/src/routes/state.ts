import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import type { AppDeps } from "../app.ts";
import { requireReady } from "../app.ts";
import { readSecrets } from "../config.ts";
import type { ClusterInfo, MachineView, StateResponse } from "../../../shared/src/types.ts";
import { readLoadStats } from "../services/load.ts";
import { readLatestEvidence, summarizeEvidence } from "../services/evidence.ts";
import { reconcile } from "../virtax/branches.ts";

export function buildMachineViews(deps: AppDeps): MachineView[] {
  const { state, config } = deps;
  const rows = state.listMachines();
  const children = new Map<string, string[]>();
  for (const r of rows) {
    if (r.parentId) {
      const list = children.get(r.parentId) ?? [];
      list.push(r.id);
      children.set(r.parentId, list);
    }
  }
  const password = readSecrets(config).pgPassword;
  return rows.map((r) => {
    let dsn: string | undefined;
    if (r.port && config.publicHost && password) {
      dsn = `postgres://${encodeURIComponent(config.pgUser)}:${encodeURIComponent(password)}@${config.publicHost}:${r.port}/${encodeURIComponent(config.pgDb)}`;
    }
    return {
      id: r.id,
      kind: r.kind,
      name: r.name,
      label: r.label ?? undefined,
      parentId: r.parentId,
      originPointId: r.originPointId ?? undefined,
      status: r.status,
      isWriter: r.isWriter,
      machineId: r.machineId ?? undefined,
      bootDiskId: r.bootDiskId ?? undefined,
      dataDiskId: r.dataDiskId ?? undefined,
      networkId: r.networkId ?? undefined,
      networkName:
        r.networkId && r.networkId === state.getSetting("network_primary_id")
          ? "offshoot-primary"
          : r.networkId && r.networkId === state.getSetting("network_branches_id")
            ? "offshoot-branches"
            : undefined,
      portId: r.portId ?? undefined,
      port: r.port ?? undefined,
      address: r.address ?? undefined,
      dsn,
      timings: r.timings ?? undefined,
      error: r.error ?? undefined,
      createdAt: r.createdAt,
      readyAt: r.readyAt ?? undefined,
      hibernatedAt: r.hibernatedAt ?? undefined,
      promotedAt: r.promotedAt ?? undefined,
      children: children.get(r.id) ?? [],
    };
  });
}

export function registerStateRoutes(app: FastifyInstance, deps: AppDeps): void {
  let clusterCache: { at: number; value: ClusterInfo } | null = null;

  async function clusterInfo(): Promise<ClusterInfo> {
    if (!deps.ops) {
      return {
        reachable: false,
        error: deps.config.virtaxConfigured
          ? "the controller started without a cluster connection; check the network and restart it"
          : "not-configured",
      };
    }
    if (clusterCache && Date.now() - clusterCache.at < 10_000) return clusterCache.value;
    let value: ClusterInfo;
    try {
      const info = await Promise.race([
        deps.ops.clusterInfo(),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error("cluster info timed out")), 2500)),
      ]);
      value = { reachable: true, build: info.build, nodes: info.nodes, workers: info.workers };
    } catch (e) {
      value = { reachable: false, error: (e as Error).message.slice(0, 200) };
    }
    clusterCache = { at: Date.now(), value };
    return value;
  }

  app.get("/api/state", async () => {
    const { config, state, mutex } = deps;
    const machines = buildMachineViews(deps);
    let evidence = null;
    try {
      const ev = readLatestEvidence(config);
      if (ev) evidence = summarizeEvidence(ev);
    } catch {
      evidence = null;
    }
    const writerId = state.getSetting("writer_machine_id") ?? state.getWriter()?.id ?? null;
    const writerPort = Number(state.getSetting("writer_port"));
    const writerHost = config.publicHost;
    const password = readSecrets(config).pgPassword;
    const writerDsn =
      writerPort > 0 && writerHost && password
        ? `postgres://${encodeURIComponent(config.pgUser)}:${encodeURIComponent(password)}@${writerHost}:${writerPort}/${encodeURIComponent(config.pgDb)}`
        : undefined;
    const pendingReleases = state.listPendingReleases();
    const body: StateResponse = {
      writerId,
      writerDsn,
      writerEndpoint: writerPort > 0 && writerHost ? { host: writerHost, port: writerPort } : undefined,
      writerBlocked: state.getSetting("writer_blocked") ?? null,
      writerVerifiedAt: state.getSetting("writer_verified_at"),
      pendingReleases,
      pendingReleaseCount: pendingReleases.length,
      machines,
      events: state.listEvents({ limit: 50 }),
      cluster: await clusterInfo(),
      load: readLoadStats(join(config.dataDir, "load-stats.json")),
      evidence,
      busy: mutex.isBusy(),
      limits: { maxBranches: config.maxBranches },
      virtaxConfigured: config.virtaxConfigured,
    };
    return body;
  });

  app.post("/api/reconcile", async () => {
    const ready = requireReady(deps);
    return deps.mutex.run(() => reconcile({ ops: ready.ops, state: ready.state }));
  });
}
