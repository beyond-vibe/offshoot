import { describe, expect, it } from "vitest";
import { maxGapBetween, summarizePhase, summarizeSamples, type LoadSamples } from "../src/services/load.ts";
import { aggregateRuns } from "../src/services/deciding-runs.ts";

describe("load sampling and phase summaries (P1.3)", () => {
  it("detects a synthetic 400 ms pause with zero failures", () => {
    const samples: LoadSamples = {
      commits: [
        { at: 0, ms: 10 },
        { at: 50, ms: 12 },
        { at: 450, ms: 11 },
        { at: 500, ms: 9 },
      ],
      failures: [],
    };
    expect(maxGapBetween(samples.commits)).toBe(400);
    const all = summarizePhase(samples, 0, 501);
    expect(all.committed).toBe(4);
    expect(all.failed).toBe(0);
    expect(all.maxGapMs).toBe(400);
    expect(all.p50Ms).toBe(10);
    expect(all.failures).toEqual([]);
  });

  it("slices phases by timestamp and attributes commits and failures to the right phase", () => {
    const samples: LoadSamples = {
      commits: [
        { at: 100, ms: 10 },
        { at: 150, ms: 20 },
        { at: 400, ms: 100 },
        { at: 900, ms: 30 },
        { at: 1200, ms: 40 },
      ],
      failures: [
        { at: 480, error: "deadlock" },
        { at: 1300, error: "timeout" },
      ],
    };
    const phases = summarizeSamples(samples, { before: [0, 450], during: [450, 1000], after: [1000, 1400] });
    expect(phases.before.committed).toBe(3); // 100, 150, 400
    expect(phases.before.failed).toBe(0);
    expect(phases.before.maxGapMs).toBe(250); // 150 -> 400
    expect(phases.during.committed).toBe(1); // 900
    expect(phases.during.failed).toBe(1);
    expect(phases.during.failures[0]?.error).toBe("deadlock");
    expect(phases.during.maxGapMs).toBeNull(); // single commit in the phase
    expect(phases.after.committed).toBe(1); // 1200
    expect(phases.after.failed).toBe(1);
    expect(phases.after.failures[0]?.error).toBe("timeout");
    expect(phases.after.p50Ms).toBe(40);
    // half-open windows: a sample exactly on the boundary belongs to the later phase
    expect(summarizePhase(samples, 100, 150).committed).toBe(1);
    expect(summarizePhase(samples, 150, 400).committed).toBe(1);
  });

  it("returns null gap and null percentiles for empty or single-sample phases", () => {
    const empty = summarizePhase({ commits: [], failures: [] }, 0, 100);
    expect(empty).toMatchObject({ committed: 0, failed: 0, p50Ms: null, p95Ms: null, maxGapMs: null, failures: [] });
    const one = summarizePhase({ commits: [{ at: 10, ms: 5 }], failures: [] }, 0, 100);
    expect(one.maxGapMs).toBeNull();
    expect(one.p50Ms).toBe(5);
  });

  it("aggregates repeated runs: overall pass requires all runs to pass and reports every miss", () => {
    const passCheck = { id: "a", label: "A", expected: "x", actual: "x", pass: true };
    const failCheck = { id: "speed", label: "Speed", expected: ">= 5x", actual: "3.2x", pass: false };
    const allPass = aggregateRuns([
      { pass: true, checks: [passCheck] },
      { pass: true, checks: [passCheck] },
    ]);
    expect(allPass).toMatchObject({ pass: true, failedRuns: 0, failures: [] });

    const oneFails = aggregateRuns([
      { pass: true, checks: [passCheck] },
      { pass: false, checks: [passCheck, failCheck] },
      { pass: false, checks: [{ ...passCheck, id: "ready", pass: false, actual: "6000 ms" }] },
    ]);
    expect(oneFails.pass).toBe(false);
    expect(oneFails.failedRuns).toBe(2);
    expect(oneFails.failures).toEqual([
      { run: 2, id: "speed", label: "Speed", expected: ">= 5x", actual: "3.2x" },
      { run: 3, id: "ready", label: "A", expected: "x", actual: "6000 ms" },
    ]);

    const noChecks = aggregateRuns([{ pass: false, checks: [] }]);
    expect(noChecks.pass).toBe(false);
    expect(noChecks.failures[0]).toMatchObject({ run: 1, id: "run" });
    expect(aggregateRuns([]).pass).toBe(false);
  });
});
