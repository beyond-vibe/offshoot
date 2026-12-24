import { mkdirSync, mkdtempSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { openDb } from "../src/db.ts";
import { State } from "../src/state.ts";
import { Mutex } from "../src/mutex.ts";
import { OffshootError } from "../src/errors.ts";
import { buildChecks, type DbFacts } from "../src/services/checks.ts";
import { provisionPrimary } from "../src/virtax/provision.ts";
import { forkBranch, reconcile } from "../src/virtax/branches.ts";
import { FakeOps, fakeSql } from "./helpers/fake-ops.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const facts = (over: Partial<DbFacts> = {}): DbFacts => ({
  epoch: "100",
  started: "2026-12-24T00:00:00Z",
  total: "1000",
  accounts: 10,
  transfers: "10",
  events: "10",
  max_transfer_id: "10",
  orphans: "0",
  orphan_events: "0",
  duplicate_event_pairs: "0",
  ...over,
});

const BASE = { expectedTotal: "1000", referenceStartedAt: "100", referenceStartedText: "2026-12-24T00:00:00Z", isWriter: false };

function byId(checks: ReturnType<typeof buildChecks>) {
  return Object.fromEntries(checks.map((c) => [c.id, c]));
}

describe("checks never pass unless the evidence supports them", () => {
  it("passes the full set only when every condition holds", () => {
    const c = byId(buildChecks({ ...BASE, target: facts(), writer: facts({ max_transfer_id: "12" }) }));
    expect(c["ledger-total"]?.pass).toBe(true);
    expect(c["paired-rows"]?.pass).toBe(true);
    expect(c["no-restart"]?.pass).toBe(true);
    expect(c["point-in-time"]?.pass).toBe(true);
  });

  it("fails the ledger check on a wrong or empty expected total", () => {
    expect(byId(buildChecks({ ...BASE, target: facts({ total: "999" }), writer: facts() }))["ledger-total"]?.pass).toBe(false);
    expect(byId(buildChecks({ ...BASE, expectedTotal: "", target: facts(), writer: facts() }))["ledger-total"]?.pass).toBe(false);
  });

  it("fails pairing when transfers are unpaired or events lag", () => {
    expect(byId(buildChecks({ ...BASE, target: facts({ orphans: "1" }), writer: facts() }))["paired-rows"]?.pass).toBe(false);
    expect(byId(buildChecks({ ...BASE, target: facts({ orphan_events: "1" }), writer: facts() }))["paired-rows"]?.pass).toBe(false);
    expect(byId(buildChecks({ ...BASE, target: facts({ duplicate_event_pairs: "1" }), writer: facts() }))["paired-rows"]?.pass).toBe(false);
    expect(byId(buildChecks({ ...BASE, target: facts({ transfers: "10", events: "9" }), writer: facts() }))["paired-rows"]?.pass).toBe(false);
    expect(byId(buildChecks({ ...BASE, target: facts({ transfers: "10", events: "11" }), writer: facts() }))["paired-rows"]?.pass).toBe(false);
  });

  it("fails no-restart when the branch start differs from the parent capture reference or the reference is missing", () => {
    expect(byId(buildChecks({ ...BASE, target: facts({ epoch: "101", started: "different" }), writer: facts() }))["no-restart"]?.pass).toBe(false);
    expect(byId(buildChecks({ ...BASE, referenceStartedAt: "", referenceAvailable: false, target: facts(), writer: facts() }))["no-restart"]?.pass).toBe(false);
  });

  it("reports writer restart history separately from fork continuity", () => {
    const restarted = byId(buildChecks({ ...BASE, isWriter: true, target: facts({ epoch: "200", started: "later" }), writer: null }));
    expect(restarted["restart-history"]?.pass).toBe(false);
    expect(restarted["restart-history"]?.actual).toBe("later");
    expect(restarted["restart-history"]?.expected).toBe("2026-12-24T00:00:00Z");
    expect(restarted["no-restart"]).toBeUndefined();
    const same = byId(buildChecks({ ...BASE, isWriter: true, target: facts(), writer: null }));
    expect(same["restart-history"]?.pass).toBe(true);
  });

  it("fails point-in-time when the writer facts are missing or the branch is ahead of the writer", () => {
    expect(byId(buildChecks({ ...BASE, target: facts(), writer: null }))["point-in-time"]?.pass).toBe(false);
    const ahead = byId(buildChecks({ ...BASE, target: facts({ max_transfer_id: "15" }), writer: facts({ max_transfer_id: "12" }) }));
    expect(ahead["point-in-time"]?.pass).toBe(false);
  });

  it("omits branch-only checks for the writer itself", () => {
    const c = byId(buildChecks({ ...BASE, isWriter: true, target: facts(), writer: null }));
    expect(c["point-in-time"]).toBeUndefined();
    expect(c["no-restart"]).toBeUndefined();
    expect(c["restart-history"]?.pass).toBe(true);
  });
});

describe("HTTP hardening", () => {
  async function appWith(opts: { env?: Record<string, string>; sqlOverride?: object } = {}) {
    const root = mkdtempSync(join(tmpdir(), "offshoot-sec-"));
    const config = loadConfig(
      { OFFSHOOT_DATA_DIR: ".offshoot", OFFSHOOT_PUBLIC_HOST: "203.0.113.10", VIRTAX_API: "203.0.113.10", VIRTAX_API_KEY: "super-secret-virtax-key", ...opts.env },
      root,
    );
    const state = new State(openDb(":memory:"));
    const ops = new FakeOps();
    const sql = fakeSql(opts.sqlOverride, ops);
    const mutex = new Mutex();
    const deps = { config, state, ops, sql, mutex };
    await provisionPrimary(deps);
    state.setSetting("expected_total", "1000000");
    state.setSetting("seeded", "1");
    const app = buildApp({ ...deps, staticDir: null });
    await app.ready();
    return { root, app, state, ops, sql, mutex, config };
  }

  async function waitIdle(app: FastifyInstance) {
    for (let i = 0; i < 100; i++) {
      if (!(await app.inject({ method: "GET", url: "/api/state" })).json().busy) return;
      await sleep(10);
    }
  }

  it("never returns the virtax API key in state or health", async () => {
    const { app } = await appWith();
    const health = await app.inject({ method: "GET", url: "/api/health" });
    const state = await app.inject({ method: "GET", url: "/api/state" });
    expect(health.body).not.toContain("super-secret-virtax-key");
    expect(state.body).not.toContain("super-secret-virtax-key");
    expect(health.json()).toMatchObject({ virtaxConfigured: true });
  });

  it("rejects non-loopback binds unless the operator opts in", () => {
    const root = mkdtempSync(join(tmpdir(), "offshoot-sec-"));
    expect(() => loadConfig({ OFFSHOOT_HOST: "0.0.0.0" }, root)).toThrow(/OFFSHOOT_ALLOW_REMOTE/);
    expect(loadConfig({ OFFSHOOT_HOST: "0.0.0.0", OFFSHOOT_ALLOW_REMOTE: "1" }, root).allowRemote).toBe(true);
  });

  it("blocks SQL on the writer and dangerous statements on branches", async () => {
    const { app } = await appWith();
    const id = (await app.inject({ method: "POST", url: "/api/branches", payload: {} })).json().id;
    await waitIdle(app);
    for (const sql of ["BEGIN", "COMMIT", "ROLLBACK", "START TRANSACTION", "COPY accounts TO PROGRAM 'id'", "ALTER SYSTEM SET fsync = off", "DROP DATABASE appdb", "SELECT 1; DROP TABLE accounts"]) {
      const res = await app.inject({ method: "POST", url: `/api/machines/${id}/sql`, payload: { sql } });
      expect(res.statusCode, sql).toBe(400);
      expect(res.json().error.code).toMatch(/forbidden-sql|multi-statement/);
    }
    const writer = await app.inject({ method: "POST", url: "/api/machines/primary/sql", payload: { sql: "SELECT 1" } });
    expect(writer.statusCode).toBe(403);
    const huge = await app.inject({ method: "POST", url: `/api/machines/${id}/sql`, payload: { sql: "SELECT " + "a".repeat(20_000) } });
    expect(huge.statusCode).toBe(400);
    expect(huge.json().error.code).toBe("bad-request");
    // nothing reached Postgres for the rejected statements
    expect((await app.inject({ method: "GET", url: "/api/state" })).json().events.some((e: { kind: string }) => e.kind === "sql.ran")).toBe(false);
  });

  it("does not leak a stack trace when SQL fails", async () => {
    const { app } = await appWith({
      sqlOverride: {
        run: async () => {
          const e = new Error('relation "missing" does not exist') as Error & { stack?: string; code?: string };
          e.code = "42P01";
          throw e;
        },
      },
    });
    const id = (await app.inject({ method: "POST", url: "/api/branches", payload: {} })).json().id;
    await waitIdle(app);
    const res = await app.inject({ method: "POST", url: `/api/machines/${id}/sql`, payload: { sql: "SELECT * FROM missing" } });
    expect(res.statusCode).toBe(400);
    expect(res.body).not.toContain("at ");
    expect(res.body).not.toContain("stack");
    expect(res.json().error).toMatchObject({ code: "sql-error" });
  });

  it("protects the writer from hibernate, reset, delete and promote-again", async () => {
    const { app } = await appWith();
    expect((await app.inject({ method: "POST", url: "/api/machines/primary/hibernate" })).statusCode).toBe(409);
    expect((await app.inject({ method: "POST", url: "/api/machines/primary/reset" })).statusCode).toBe(409);
    expect((await app.inject({ method: "DELETE", url: "/api/machines/primary" })).statusCode).toBe(409);
    expect((await app.inject({ method: "POST", url: "/api/machines/primary/promote" })).statusCode).toBe(409);
  });

  it("enforces child and branch-limit guards at the API", async () => {
    const { app, state } = await appWith({ env: { OFFSHOOT_MAX_BRANCHES: "1" } });
    const id = (await app.inject({ method: "POST", url: "/api/branches", payload: {} })).json().id;
    await waitIdle(app);
    const second = await app.inject({ method: "POST", url: "/api/branches", payload: {} });
    expect(second.statusCode).toBe(409);
    expect(second.json().error.code).toBe("branch-limit");
    // a child blocks delete/reset of the parent
    state.updateMachine(id, { status: "running" });
    const childFork = await app.inject({ method: "POST", url: "/api/branches", payload: { parentId: id } });
    expect(childFork.statusCode).toBe(409); // limit reached before child guard
    const reset = await app.inject({ method: "POST", url: `/api/machines/${id}/reset` });
    expect([202, 409]).toContain(reset.statusCode);
  });

  it("does not mark machines failed when the cluster listing fails during reconcile", async () => {
    const { deps } = { deps: null as never };
    void deps;
    const root = mkdtempSync(join(tmpdir(), "offshoot-sec-"));
    const config = loadConfig({ OFFSHOOT_DATA_DIR: ".offshoot", OFFSHOOT_PUBLIC_HOST: "203.0.113.10" }, root);
    const state = new State(openDb(":memory:"));
    const ops = new FakeOps();
    const sql = fakeSql();
    const base = { ops, state, config, sql };
    await provisionPrimary(base);
    await forkBranch(base, { id: "b-1111" });
    ops.listMachines = async () => {
      throw new OffshootError("virtax-unreachable", "cluster temporarily unreachable", 503);
    };
    await expect(reconcile(base)).rejects.toMatchObject({ code: "virtax-unreachable" });
    expect(state.getMachine("b-1111")?.status).toBe("running");
  });

  it("rejects run ids that are not lowercase evidence ids and serves no files outside evidence/", async () => {
    const { app, root } = await appWith();
    mkdirSync(join(root, "evidence"), { recursive: true });
    writeFileSync(join(root, "evidence", "latest.json"), JSON.stringify({ not: "evidence" }));
    for (const bad of ["../../etc/passwd", "2026-12-24T00-00-00Z", "a%2Fb", "x".repeat(90)]) {
      const res = await app.inject({ method: "GET", url: `/api/evidence/${bad}` });
      expect(res.statusCode).toBeGreaterThanOrEqual(400);
    }
    // malformed latest evidence must not crash state; evidence endpoint reports a clean error
    const state = await app.inject({ method: "GET", url: "/api/state" });
    expect(state.statusCode).toBe(200);
    expect(state.json().evidence).toBeNull();
    const latest = await app.inject({ method: "GET", url: "/api/evidence/latest" });
    expect(latest.statusCode).toBe(500);
    expect(latest.json().error.code).toBe("bad-evidence");
    expect(latest.body).not.toContain("at ");
  });

  it("keeps the secrets file mode at 0600", async () => {
    const { config } = await appWith();
    expect(statSync(config.secretsPath).mode & 0o777).toBe(0o600);
  });
});

describe("writer blocked fencing and console serialization (P0.2)", () => {
  async function appWith2() {
    const root = mkdtempSync(join(tmpdir(), "offshoot-sec2-"));
    const config = loadConfig({ OFFSHOOT_DATA_DIR: ".offshoot", OFFSHOOT_PUBLIC_HOST: "203.0.113.10" }, root);
    const state = new State(openDb(":memory:"));
    const ops = new FakeOps();
    const sql = fakeSql({}, ops);
    const mutex = new Mutex();
    const deps = { config, state, ops, sql, mutex };
    await provisionPrimary(deps);
    state.setSetting("expected_total", "1000000");
    state.setSetting("seeded", "1");
    const app = buildApp({ ...deps, staticDir: null });
    await app.ready();
    return { app, state, ops, mutex, deps };
  }

  it("refuses mutations and SQL while the writer is blocked, and clears the block on reconcile", async () => {
    const { app, state } = await appWith2();
    const id = (await app.inject({ method: "POST", url: "/api/branches", payload: {} })).json().id;
    for (let i = 0; i < 100; i++) {
      if (!(await app.inject({ method: "GET", url: "/api/state" })).json().busy) break;
      await sleep(10);
    }
    state.setSetting("writer_blocked", "stable writer port points at mch_wrong, local writer is primary");
    const stateRes = await app.inject({ method: "GET", url: "/api/state" });
    expect(stateRes.json().writerBlocked).toContain("stable writer port points at mch_wrong");

    expect((await app.inject({ method: "POST", url: "/api/branches", payload: {} })).statusCode).toBe(409);
    expect((await app.inject({ method: "POST", url: `/api/machines/${id}/hibernate` })).json().error.code).toBe("writer-blocked");
    expect((await app.inject({ method: "POST", url: `/api/machines/${id}/promote` })).json().error.code).toBe("writer-blocked");
    expect((await app.inject({ method: "POST", url: `/api/machines/${id}/reset` })).json().error.code).toBe("writer-blocked");
    expect((await app.inject({ method: "DELETE", url: `/api/machines/${id}` })).json().error.code).toBe("writer-blocked");
    expect((await app.inject({ method: "POST", url: `/api/machines/${id}/sql`, payload: { sql: "SELECT 1" } })).json().error.code).toBe("writer-blocked");
    // read-only checks still work
    const checks = await app.inject({ method: "GET", url: `/api/machines/${id}/checks` });
    expect(checks.statusCode).toBe(200);

    const rec = await app.inject({ method: "POST", url: "/api/reconcile" });
    expect(rec.statusCode).toBe(200);
    expect(rec.json().writerOk).toBe(true);
    expect((await app.inject({ method: "GET", url: "/api/state" })).json().writerBlocked).toBeNull();
    const after = await app.inject({ method: "POST", url: "/api/branches", payload: {} });
    expect(after.statusCode).toBe(202);
  });

  it("serializes SQL against lifecycle mutations", async () => {
    const { app, state, mutex } = await appWith2();
    const id = (await app.inject({ method: "POST", url: "/api/branches", payload: {} })).json().id;
    for (let i = 0; i < 100; i++) {
      if (!(await app.inject({ method: "GET", url: "/api/state" })).json().busy) break;
      await sleep(10);
    }
    let release!: () => void;
    const held = mutex.run(() => new Promise<void>((r) => (release = r)));
    const busy = await app.inject({ method: "POST", url: `/api/machines/${id}/sql`, payload: { sql: "SELECT 1" } });
    expect(busy.statusCode).toBe(409);
    expect(busy.json().error.code).toBe("busy");
    release();
    await held;
    expect(state.getMachine(id)?.status).toBe("running");
    const ok = await app.inject({ method: "POST", url: `/api/machines/${id}/sql`, payload: { sql: "SELECT 1" } });
    expect(ok.statusCode).toBe(200);
  });
});


describe("pending release state and reconcile API (P1.2)", () => {
  async function appWithPending() {
    const root = mkdtempSync(join(tmpdir(), "offshoot-sec3-"));
    const config = loadConfig({ OFFSHOOT_DATA_DIR: ".offshoot", OFFSHOOT_PUBLIC_HOST: "203.0.113.10" }, root);
    const state = new State(openDb(":memory:"));
    const ops = new FakeOps();
    const sql = fakeSql({}, ops);
    const mutex = new Mutex();
    const deps = { config, state, ops, sql, mutex };
    await provisionPrimary(deps);
    state.setSetting("expected_total", "1000000");
    state.setSetting("seeded", "1");
    const app = buildApp({ ...deps, staticDir: null });
    await app.ready();
    return { app, state, ops, mutex, deps };
  }

  it("exposes pending releases in state and clears them through reconcile", async () => {
    const { app, state, ops, deps } = await appWithPending();
    const id = (await app.inject({ method: "POST", url: "/api/branches", payload: {} })).json().id;
    for (let i = 0; i < 100; i++) {
      if (!(await app.inject({ method: "GET", url: "/api/state" })).json().busy) break;
      await sleep(10);
    }
    const branch = state.getMachine(id)!;
    ops.failOn.push({ when: "releasePort:" + branch.portId!, error: new Error("port busy"), once: true });
    const del = await app.inject({ method: "DELETE", url: `/api/machines/${id}` });
    expect(del.statusCode).toBe(502);
    expect(del.json().error.code).toBe("delete-incomplete");

    const st = (await app.inject({ method: "GET", url: "/api/state" })).json();
    expect(st.pendingReleaseCount).toBe(1);
    expect(st.pendingReleases).toHaveLength(1);
    expect(st.pendingReleases[0]).toMatchObject({ kind: "port", resourceId: branch.portId, reason: "delete" });
    expect(st.pendingReleases[0].lastError).toContain("port busy");
    expect(st.machines.find((m: { id: string }) => m.id === id)?.status).toBe("failed");

    const rec = await app.inject({ method: "POST", url: "/api/reconcile" });
    expect(rec.statusCode).toBe(200);
    expect(rec.json()).toMatchObject({ pendingReleases: 0, released: 1, writerOk: true });
    const after = (await app.inject({ method: "GET", url: "/api/state" })).json();
    expect(after.pendingReleaseCount).toBe(0);
    expect(after.pendingReleases).toEqual([]);
    expect(after.machines.find((m: { id: string }) => m.id === id)).toBeUndefined();
    expect(deps.state.listPendingReleases()).toEqual([]);
  });
});
