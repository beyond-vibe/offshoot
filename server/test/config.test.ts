import { mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ensurePgPassword, loadConfig, readSecrets } from "../src/config.ts";
import { openDb } from "../src/db.ts";
import { Mutex } from "../src/mutex.ts";
import { State } from "../src/state.ts";

const tempRoot = () => mkdtempSync(join(tmpdir(), "offshoot-test-"));

describe("config", () => {
  it("applies defaults and reports virtaxConfigured=false without keys", () => {
    const root = tempRoot();
    const c = loadConfig({}, root);
    expect(c.host).toBe("127.0.0.1");
    expect(c.port).toBe(4310);
    expect(c.maxBranches).toBe(6);
    expect(c.virtaxConfigured).toBe(false);
    expect(c.dbPath).toBe(join(root, ".offshoot/offshoot.sqlite"));
  });

  it("reports virtaxConfigured=true when both env keys are set", () => {
    const c = loadConfig({ VIRTAX_API: "203.0.113.5", VIRTAX_API_KEY: "k" }, tempRoot());
    expect(c.virtaxConfigured).toBe(true);
    expect(c.publicHost).toBeUndefined();
  });

  it("rejects invalid values and non-loopback bind without opt-in", () => {
    const root = tempRoot();
    expect(() => loadConfig({ OFFSHOOT_PORT: "abc" }, root)).toThrow(/OFFSHOOT_PORT/);
    expect(() => loadConfig({ OFFSHOOT_PORT: "70000" }, root)).toThrow(/OFFSHOOT_PORT/);
    expect(() => loadConfig({ OFFSHOOT_HOST: "0.0.0.0" }, root)).toThrow(/OFFSHOOT_ALLOW_REMOTE/);
    expect(loadConfig({ OFFSHOOT_HOST: "0.0.0.0", OFFSHOOT_ALLOW_REMOTE: "1" }, root).allowRemote).toBe(true);
  });

  it("writes the generated Postgres password to a 0600 secrets file", () => {
    const root = tempRoot();
    const c = loadConfig({ OFFSHOOT_DATA_DIR: ".offshoot" }, root);
    const p1 = ensurePgPassword(c);
    const p2 = ensurePgPassword(c);
    expect(p1).toMatch(/^[0-9a-f]{48}$/);
    expect(p2).toBe(p1);
    expect(readSecrets(c).pgPassword).toBe(p1);
    expect(statSync(c.secretsPath).mode & 0o777).toBe(0o600);
  });
});

describe("storage and mutex", () => {
  it("stores machines, switches the writer atomically and orders events", () => {
    const state = new State(openDb(":memory:"));
    state.insertMachine({ id: "primary", kind: "primary", name: "offshoot-primary", createdAt: "2026-12-24T00:00:00.000Z", isWriter: true });
    state.insertMachine({ id: "b-9c1e", kind: "branch", name: "offshoot-b-9c1e", parentId: "primary", createdAt: "2026-12-24T00:01:00.000Z" });
    state.updateMachine("b-9c1e", { status: "running", timings: { totalMs: 1234 }, port: 31000 });
    expect(state.getWriter()?.id).toBe("primary");
    state.setWriter("b-9c1e");
    expect(state.getWriter()?.id).toBe("b-9c1e");
    expect(state.getMachine("primary")?.isWriter).toBe(false);
    expect(state.getMachine("b-9c1e")?.timings?.totalMs).toBe(1234);
    expect(state.getMachine("b-9c1e")?.port).toBe(31000);

    state.addEvent({ machineId: "b-9c1e", kind: "fork.requested" });
    state.addEvent({ machineId: "b-9c1e", kind: "fork.ready", data: { totalMs: 1234 } });
    const events = state.listEvents({ machineId: "b-9c1e", limit: 10 });
    expect(events.map((e) => e.kind)).toEqual(["fork.requested", "fork.ready"]);
    expect(events[1]?.data).toEqual({ totalMs: 1234 });

    state.addSqlRun({ machineId: "b-9c1e", sql: "SELECT 1", durationMs: 4, rowCount: 1, ok: true });
    expect(state.listSqlRuns("b-9c1e")).toHaveLength(1);
    state.close();
  });

  it("rejects overlapping mutations immediately", async () => {
    const m = new Mutex();
    let release!: () => void;
    const first = m.run(() => new Promise<void>((r) => (release = r)));
    expect(m.isBusy()).toBe(true);
    await expect(m.run(async () => 1)).rejects.toMatchObject({ code: "busy" });
    release();
    await first;
    expect(m.isBusy()).toBe(false);
    await expect(m.run(async () => 2)).resolves.toBe(2);
  });
});
