import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.ts";
import { readEvidence, readLatestEvidence, summarizeEvidence } from "../src/services/evidence.ts";

function ev(runId = "2026-12-24t00-00-00z", pass = true) {
  return {
    runId,
    startedAt: "2026-12-24T00:00:00.000Z",
    finishedAt: "2026-12-24T00:00:30.000Z",
    commit: "abc1234",
    pass,
    fixture: { dbSizeBytes: 100, accounts: 1, transfers: 1, events: 1 },
    environment: {},
    timings: { totalMs: 1000 },
    baselineMs: 5000,
    baselineMethod: "dump",
    speedRatio: 5,
    readyMs: 1000,
    failedTx: 0,
    postmasterStart: "x",
    load: { concurrency: 8, committed: 1, failed: 0, rolledBack: 0, p50Ms: 1, p95Ms: 2 },
    checks: [
      { id: "a", label: "A", expected: "x", actual: "x", pass: true },
      { id: "b", label: "B", expected: "x", actual: "y", pass: false },
    ],
    resources: [],
    negative: { branchMaxTransferId: 1, primaryMaxTransferIdAfter: 2, preMarkerOnBranch: true, postMarkerOnBranch: false, branchTokenOnWriter: false, branchTokenOnSiblings: false, passed: true },
    caveats: [],
  };
}

function setup() {
  const root = mkdtempSync(join(tmpdir(), "offshoot-evidence-"));
  mkdirSync(join(root, "evidence"), { recursive: true });
  const config = loadConfig({ OFFSHOOT_DATA_DIR: ".offshoot" }, root);
  return { root, config, dir: join(root, "evidence") };
}

describe("evidence service", () => {
  it("returns null when no latest evidence exists", () => {
    const { config } = setup();
    expect(readLatestEvidence(config)).toBeNull();
  });

  it("reads and summarizes a valid evidence file", () => {
    const { config, dir } = setup();
    const e = ev("2026-12-24t01-02-03z");
    writeFileSync(join(dir, `deciding-test-${e.runId}.json`), JSON.stringify(e));
    writeFileSync(join(dir, "latest.json"), JSON.stringify(e));
    expect(readLatestEvidence(config)?.runId).toBe(e.runId);
    const got = readEvidence(config, e.runId);
    expect(got.pass).toBe(true);
    expect(summarizeEvidence(got)).toEqual({
      runId: e.runId,
      finishedAt: e.finishedAt,
      pass: true,
      readyMs: 1000,
      baselineMs: 5000,
      speedRatio: 5,
      failedTx: 0,
      checksPassed: 1,
      checksTotal: 2,
    });
  });

  it("rejects malformed JSON and files missing required fields", () => {
    const { config, dir } = setup();
    writeFileSync(join(dir, "latest.json"), "{not json");
    expect(() => readLatestEvidence(config)).toThrow(/not valid JSON/);
    writeFileSync(join(dir, "latest.json"), JSON.stringify({ runId: "x", pass: true }));
    expect(() => readLatestEvidence(config)).toThrow(/not an Offshoot evidence file/);
  });

  it("rejects bad run ids and path traversal", () => {
    const { config, dir } = setup();
    for (const bad of ["../etc/passwd", "a/b", "UPPER", "", "a".repeat(90)]) {
      expect(() => readEvidence(config, bad)).toThrow();
    }
    expect(() => readEvidence(config, "2099-01-01t00-00-00z")).toThrow(/no evidence/);
    // a file outside evidence/ with a matching name must not be served
    writeFileSync(join(dir, "..", "deciding-test-evil.json"), JSON.stringify(ev("evil")));
    expect(() => readEvidence(config, "evil")).toThrow();
  });

  it("rejects an evidence file whose runId does not match its name", () => {
    const { config, dir } = setup();
    writeFileSync(join(dir, "deciding-test-2026-12-24t00-00-00z.json"), JSON.stringify(ev("2026-12-24t00-00-01z")));
    expect(() => readEvidence(config, "2026-12-24t00-00-00z")).toThrow(/does not match/);
  });

  it("falls back to latest.json only when its runId matches", () => {
    const { config, dir } = setup();
    const e = ev("2026-12-24t05-05-05z");
    writeFileSync(join(dir, "latest.json"), JSON.stringify(e));
    expect(readEvidence(config, e.runId).runId).toBe(e.runId);
    expect(() => readEvidence(config, "2026-12-24t05-05-06z")).toThrow(/no evidence/);
  });
});
