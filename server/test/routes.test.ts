import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.ts";
import { loadConfig, readSecrets } from "../src/config.ts";
import { openDb } from "../src/db.ts";
import { State } from "../src/state.ts";
import { Mutex } from "../src/mutex.ts";
import { provisionPrimary } from "../src/virtax/provision.ts";
import { FakeOps, fakeSql } from "./helpers/fake-ops.ts";
import type { DbFacts, SqlExecution, SqlOps } from "../src/services/checks.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const FACTS: DbFacts = {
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
};

function evidence(runId = "2026-12-24t00-00-00z") {
  return {
    runId,
    startedAt: "2026-12-24T00:00:00.000Z",
    finishedAt: "2026-12-24T00:00:30.000Z",
    commit: "abc1234",
    pass: true,
    fixture: { dbSizeBytes: 498000000, accounts: 20000, transfers: 1400000, events: 1400000 },
    environment: { region: "ap-southeast-1", workerInstanceType: "m8i.xlarge", controlInstanceType: "m7i.large", kernel: "7.0.0", virtaxBuild: "f4b34be023851dd2", postgresVersion: "17.12" },
    timings: { captureMs: 1300, copyMs: 500, createMs: 1200, readyMs: 200, totalMs: 3200 },
    baselineMs: 24000,
    baselineMethod: "pg_dump -Fc + createdb + pg_restore (load paused)",
    speedRatio: 7.5,
    readyMs: 3200,
    failedTx: 0,
    postmasterStart: "2026-12-24T00:00:00Z",
    load: { concurrency: 8, committed: 500, failed: 0, rolledBack: 0, p50Ms: 205, p95Ms: 240, warmupSeconds: 3 },
    checks: [
      { id: "ready", label: "Ready under 5 s", expected: "<= 5000 ms", actual: "3200 ms", pass: true },
      { id: "no-restart", label: "Postgres never restarted", expected: "2026-12-24T00:00:00Z", actual: "2026-12-24T00:00:00Z", pass: true },
    ],
    resources: [{ kind: "machine", id: "mch_x", name: "offshoot-b-1111", phase: "running" }],
    negative: { branchMaxTransferId: 100, primaryMaxTransferIdAfter: 140, preMarkerOnBranch: true, postMarkerOnBranch: false, branchTokenOnWriter: false, branchTokenOnSiblings: false, passed: true },
    caveats: ["one run"],
  };
}

async function makeApp(opts: { sql?: Partial<SqlOps>; seed?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), "offshoot-routes-"));
  const config = loadConfig({ OFFSHOOT_DATA_DIR: ".offshoot", OFFSHOOT_PUBLIC_HOST: "203.0.113.10" }, root);
  const state = new State(openDb(":memory:"));
  const ops = new FakeOps();
  const sql = fakeSql(opts.sql, ops);
  const mutex = new Mutex();
  const deps = { config, state, ops, sql, mutex };
  await provisionPrimary(deps);
  if (opts.seed !== false) {
    state.setSetting("expected_total", "1000000");
    state.setSetting("seed_max_transfer_id", "10");
    state.setSetting("seeded", "1");
  }
  const app = buildApp({ ...deps, staticDir: null });
  await app.ready();
  return { root, config, state, ops, sql, mutex, app };
}

async function waitIdle(app: FastifyInstance): Promise<void> {
  for (let i = 0; i < 100; i++) {
    const res = await app.inject({ method: "GET", url: "/api/state" });
    if (!res.json().busy) return;
    await sleep(10);
  }
  throw new Error("app never became idle");
}

describe("HTTP API", () => {
  it("reports health and state with endpoint metadata but no DSN or password", async () => {
    const { app, config, state } = await makeApp();
    const password = readSecrets(config).pgPassword!;
    const health = await app.inject({ method: "GET", url: "/api/health" });
    expect(health.statusCode).toBe(200);
    expect(health.json()).toMatchObject({ ok: true, version: "0.1.0" });
    expect(health.body).not.toContain(password);

    const res = await app.inject({ method: "GET", url: "/api/state" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.writerId).toBe("primary");
    expect(body.machines).toHaveLength(1);
    expect(body.machines[0]).toMatchObject({ id: "primary", kind: "primary", status: "running", isWriter: true, children: [] });
    expect(body.machines[0].dsn).toBeUndefined();
    expect(body.machines[0].endpoint).toEqual({ host: "203.0.113.10", port: body.machines[0].port });
    expect(body.writerDsn).toBeUndefined();
    expect(body.writerEndpoint).toEqual({ host: "203.0.113.10", port: Number(state.getSetting("writer_port")) });
    expect(res.body).not.toContain(password);
    expect(res.body).not.toContain("postgres://");
    expect(JSON.stringify(state.listEvents({ limit: 500 }))).not.toContain(password);
    expect(config.dbPath).toContain(".offshoot");
  });

  it("returns the writer DSN and own-port DSN on demand, following promotion, and never logs them", async () => {
    const { app, config, state } = await makeApp();
    const password = readSecrets(config).pgPassword!;
    const dsnFor = (port: number) => `postgres://postgres:${password}@203.0.113.10:${port}/appdb`;
    const writerPort = Number(state.getSetting("writer_port"));

    const eventsBefore = state.listEvents({ limit: 500 }).length;
    const primaryDsn = await app.inject({ method: "GET", url: "/api/machines/primary/dsn" });
    expect(primaryDsn.statusCode).toBe(200);
    expect(primaryDsn.json()).toEqual({ dsn: dsnFor(writerPort), endpoint: "writer", host: "203.0.113.10", port: writerPort });
    expect(state.listEvents({ limit: 500 }).length).toBe(eventsBefore); // DSN fetch is not an event
    expect(JSON.stringify(state.listEvents({ limit: 500 }))).not.toContain(password);

    const id = (await app.inject({ method: "POST", url: "/api/branches", payload: {} })).json().id;
    await waitIdle(app);
    const branch = state.getMachine(id)!;
    const branchDsn = await app.inject({ method: "GET", url: `/api/machines/${id}/dsn` });
    expect(branchDsn.statusCode).toBe(200);
    expect(branchDsn.json()).toEqual({ dsn: dsnFor(branch.port!), endpoint: "own", host: "203.0.113.10", port: branch.port });

    const promoted = await app.inject({ method: "POST", url: `/api/machines/${id}/promote` });
    expect(promoted.statusCode).toBe(200);
    const writerAfter = Number(state.getSetting("writer_port"));
    expect(writerAfter).toBe(writerPort);
    const promotedDsn = await app.inject({ method: "GET", url: `/api/machines/${id}/dsn` });
    expect(promotedDsn.json()).toEqual({ dsn: dsnFor(writerPort), endpoint: "writer", host: "203.0.113.10", port: writerPort });
    const oldWriter = state.getMachine("primary")!;
    expect(oldWriter.port).not.toBe(writerPort);
    const oldWriterDsn = await app.inject({ method: "GET", url: "/api/machines/primary/dsn" });
    expect(oldWriterDsn.json()).toEqual({ dsn: dsnFor(oldWriter.port!), endpoint: "own", host: "203.0.113.10", port: oldWriter.port });

    const stateRes = await app.inject({ method: "GET", url: "/api/state" });
    expect(stateRes.body).not.toContain(password);
    expect(stateRes.body).not.toContain("postgres://");
    expect(JSON.stringify(state.listEvents({ limit: 500 }))).not.toContain(password);
    expect(JSON.stringify(state.listEvents({ limit: 500 }))).not.toContain("postgres://");

    const missing = await app.inject({ method: "GET", url: "/api/machines/b-0000/dsn" });
    expect(missing.statusCode).toBe(404);
    expect(missing.json().error.code).toBe("no-such-machine");
    expect(missing.body).not.toContain(password);
  });

  it("refuses a DSN when the writer is blocked, ambiguous, or a machine has no port", async () => {
    const { app, config, state } = await makeApp();
    const password = readSecrets(config).pgPassword!;
    state.setSetting("writer_blocked", "stable writer port points at mch_wrong");
    const blocked = await app.inject({ method: "GET", url: "/api/machines/primary/dsn" });
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json().error.code).toBe("writer-blocked");
    expect(blocked.body).not.toContain(password);
    expect(blocked.body).not.toContain("postgres://");
    state.deleteSetting("writer_blocked");

    const id = (await app.inject({ method: "POST", url: "/api/branches", payload: {} })).json().id;
    await waitIdle(app);
    state.setSetting("writer_machine_id", id); // rows still say primary is writer: ambiguous
    for (const machine of ["primary", id]) {
      const res = await app.inject({ method: "GET", url: `/api/machines/${machine}/dsn` });
      expect(res.statusCode).toBe(409);
      expect(res.json().error.code).toBe("writer-blocked");
    }

    state.insertMachine({ id: "b-0f0f", kind: "branch", name: "offshoot-b-0f0f", parentId: "primary", status: "failed", createdAt: new Date().toISOString() });
    const noPort = await app.inject({ method: "GET", url: "/api/machines/b-0f0f/dsn" });
    expect(noPort.statusCode).toBe(409);
    expect(noPort.json().error.code).toBe("no-port");
    expect(noPort.body).not.toContain(password);
  });

  it("validates input and forks a branch in the background", async () => {
    const { app, state } = await makeApp();
    const bad = await app.inject({ method: "POST", url: "/api/branches", payload: { label: "<script>" } });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.code).toBe("bad-request");

    const created = await app.inject({ method: "POST", url: "/api/branches", payload: { label: "billing fix" } });
    expect(created.statusCode).toBe(202);
    const { id } = created.json();
    expect(id).toMatch(/^b-[0-9a-f]{4}$/);
    await waitIdle(app);
    const branch = state.getMachine(id)!;
    expect(branch.status).toBe("running");
    expect(branch.parentId).toBe("primary");
    expect(branch.label).toBe("billing fix");
    expect(branch.timings?.totalMs).toBeGreaterThanOrEqual(0);
    const res = await app.inject({ method: "GET", url: "/api/state" });
    expect(res.json().machines.find((m: { id: string }) => m.id === id).parentId).toBe("primary");
  });

  it("rejects forks while a mutation is in progress", async () => {
    const { app, mutex } = await makeApp();
    let release!: () => void;
    const held = mutex.run(() => new Promise<void>((r) => (release = r)));
    const res = await app.inject({ method: "POST", url: "/api/branches", payload: {} });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe("busy");
    release();
    await held;
  });

  it("runs SQL on branches only, rejects multi-statement and transaction control", async () => {
    const calls: string[] = [];
    const { app, state } = await makeApp({
      sql: {
        run: async (port, sql): Promise<SqlExecution> => {
          calls.push(`${port}:${sql}`);
          return { command: "SELECT", columns: ["ok"], rows: [{ ok: 1 }], rowCount: 1 };
        },
      },
    });
    const created = await app.inject({ method: "POST", url: "/api/branches", payload: {} });
    const id = created.json().id;
    await waitIdle(app);

    const onPrimary = await app.inject({ method: "POST", url: "/api/machines/primary/sql", payload: { sql: "SELECT 1" } });
    expect(onPrimary.statusCode).toBe(403);
    expect(onPrimary.json().error.code).toBe("read-only-primary");

    const branch = state.getMachine(id)!;
    const ok = await app.inject({ method: "POST", url: `/api/machines/${id}/sql`, payload: { sql: "SELECT 1;" } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ command: "SELECT", columns: ["ok"], rows: [{ ok: 1 }], rowCount: 1 });
    expect(calls).toEqual([`${branch.port}:SELECT 1`]);

    const multi = await app.inject({ method: "POST", url: `/api/machines/${id}/sql`, payload: { sql: "SELECT 1; SELECT 2" } });
    expect(multi.statusCode).toBe(400);
    expect(multi.json().error.code).toBe("multi-statement");

    const begin = await app.inject({ method: "POST", url: `/api/machines/${id}/sql`, payload: { sql: "BEGIN" } });
    expect(begin.statusCode).toBe(400);
    expect(begin.json().error.code).toBe("forbidden-sql");

    const empty = await app.inject({ method: "POST", url: `/api/machines/${id}/sql`, payload: { sql: "  ;  " } });
    expect(empty.statusCode).toBe(400);
    expect(state.listSqlRuns(id)).toHaveLength(1);
  });

  it("maps SQL errors to 400 with the Postgres message and records the failed run", async () => {
    const { app, state } = await makeApp({
      sql: {
        run: async () => {
          const e = new Error('relation "nope" does not exist');
          (e as Error & { code?: string }).code = "42P01";
          throw e;
        },
      },
    });
    const id = (await app.inject({ method: "POST", url: "/api/branches", payload: {} })).json().id;
    await waitIdle(app);
    const res = await app.inject({ method: "POST", url: `/api/machines/${id}/sql`, payload: { sql: "SELECT * FROM nope" } });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatchObject({ code: "sql-error" });
    expect(res.json().error.message).toContain("does not exist");
    expect(state.listSqlRuns(id)[0]?.ok).toBe(false);
    expect(state.listEvents({ machineId: id }).map((e) => e.kind)).toContain("sql.failed");
  });

  it("serves checks, hibernate, wake, promote, reset and delete over HTTP", async () => {
    let primaryPort: number | undefined;
    const { app, state, ops } = await makeApp({
      sql: {
        query: async <T extends Record<string, unknown>>(port: number): Promise<T[]> => {
          primaryPort ??= port;
          return [port === primaryPort ? { ...FACTS, max_transfer_id: "40" } : { ...FACTS, max_transfer_id: "20" }] as unknown as T[];
        },
      },
    });
    const id = (await app.inject({ method: "POST", url: "/api/branches", payload: {} })).json().id;
    await waitIdle(app);

    const checks = await app.inject({ method: "GET", url: `/api/machines/${id}/checks` });
    expect(checks.statusCode).toBe(200);
    const byId = Object.fromEntries(checks.json().checks.map((c: { id: string; pass: boolean }) => [c.id, c.pass]));
    expect(byId["ledger-total"]).toBe(true);
    expect(byId["no-restart"]).toBe(true);
    expect(byId["point-in-time"]).toBe(true);

    const hibernated = await app.inject({ method: "POST", url: `/api/machines/${id}/hibernate` });
    expect(hibernated.statusCode).toBe(200);
    expect(hibernated.json().status).toBe("hibernated");
    const sqlAsleep = await app.inject({ method: "POST", url: `/api/machines/${id}/sql`, payload: { sql: "SELECT 1" } });
    expect(sqlAsleep.statusCode).toBe(409);
    const woken = await app.inject({ method: "POST", url: `/api/machines/${id}/wake` });
    expect(woken.json().status).toBe("running");

    const promoted = await app.inject({ method: "POST", url: `/api/machines/${id}/promote` });
    expect(promoted.statusCode).toBe(200);
    expect(promoted.json().writerId).toBe(id);
    expect(state.getMachine("primary")?.isWriter).toBe(false);

    const resetWriter = await app.inject({ method: "POST", url: `/api/machines/${id}/reset` });
    expect(resetWriter.statusCode).toBe(409);
    expect(resetWriter.json().error.code).toBe("writer-protected");

    const delWriter = await app.inject({ method: "DELETE", url: `/api/machines/${id}` });
    expect(delWriter.statusCode).toBe(409);

    // promote primary (now a demoted non-writer) back: allowed
    const back = await app.inject({ method: "POST", url: "/api/machines/primary/promote" });
    expect(back.statusCode).toBe(200);
    expect(back.json().writerId).toBe("primary");

    const reset = await app.inject({ method: "POST", url: `/api/machines/${id}/reset` });
    expect(reset.statusCode).toBe(202);
    await waitIdle(app);
    expect(state.getMachine(id)?.status).toBe("running");

    const del = await app.inject({ method: "DELETE", url: `/api/machines/${id}` });
    expect(del.statusCode).toBe(204);
    expect(state.getMachine(id)).toBeUndefined();
    expect(ops.machines.has(state.getMachine("primary")!.machineId!)).toBe(true);
  });

  it("reconciles via API and rejects unknown API routes with JSON", async () => {
    const { app, state, ops } = await makeApp();
    const id = (await app.inject({ method: "POST", url: "/api/branches", payload: {} })).json().id;
    await waitIdle(app);
    ops.machines.delete(state.getMachine(id)!.machineId!);
    const rec = await app.inject({ method: "POST", url: "/api/reconcile" });
    expect(rec.statusCode).toBe(200);
    expect(rec.json()).toMatchObject({ checked: 2, markedFailed: 1 });
    expect(state.getMachine(id)?.status).toBe("failed");

    const missing = await app.inject({ method: "GET", url: "/api/nope" });
    expect(missing.statusCode).toBe(404);
    expect(missing.json().error.code).toBe("not-found");
  });

  it("serves evidence files and rejects traversal or invalid run ids", async () => {
    const { app, config, root } = await makeApp();
    const none = await app.inject({ method: "GET", url: "/api/evidence/latest" });
    expect(none.statusCode).toBe(404);
    expect(none.json().error.code).toBe("no-evidence");

    mkdirSync(join(root, "evidence"), { recursive: true });
    const ev = evidence();
    writeFileSync(join(root, "evidence", `deciding-test-${ev.runId}.json`), JSON.stringify(ev));
    writeFileSync(join(root, "evidence", "latest.json"), JSON.stringify(ev));

    const latest = await app.inject({ method: "GET", url: "/api/evidence/latest" });
    expect(latest.statusCode).toBe(200);
    expect(latest.json().runId).toBe(ev.runId);
    const byId = await app.inject({ method: "GET", url: `/api/evidence/${ev.runId}` });
    expect(byId.statusCode).toBe(200);
    const raw = await app.inject({ method: "GET", url: `/api/evidence/${ev.runId}/raw` });
    expect(raw.statusCode).toBe(200);
    expect(raw.headers["content-disposition"]).toContain("offshoot-evidence-");
    const bad = await app.inject({ method: "GET", url: "/api/evidence/..%2F..%2Fetc%2Fpasswd" });
    expect(bad.statusCode).toBeGreaterThanOrEqual(400);
    expect([400, 404]).toContain(bad.statusCode);
    const missing = await app.inject({ method: "GET", url: "/api/evidence/2099-01-01t00-00-00z" });
    expect(missing.statusCode).toBe(404);
    expect(config.evidenceDir).toContain(root);
  });
});
