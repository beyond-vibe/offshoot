import type { EvidenceCheck } from "../../../shared/src/types.ts";

export interface RunOutcome {
  pass: boolean;
  checks: EvidenceCheck[];
}

export interface RunFailure {
  run: number;
  id: string;
  label: string;
  expected: string;
  actual: string;
}

/** Overall pass requires every run to pass; every failed check is reported with its 1-based run number. */
export function aggregateRuns(runs: RunOutcome[]): { pass: boolean; failedRuns: number; failures: RunFailure[] } {
  const failures: RunFailure[] = [];
  runs.forEach((run, index) => {
    const runNumber = index + 1;
    let recorded = false;
    for (const check of run.checks) {
      if (!check.pass) {
        failures.push({ run: runNumber, id: check.id, label: check.label, expected: check.expected, actual: check.actual });
        recorded = true;
      }
    }
    if (!run.pass && !recorded) {
      failures.push({ run: runNumber, id: "run", label: "Run did not pass", expected: "pass", actual: "failed" });
    }
  });
  return { pass: runs.length > 0 && runs.every((r) => r.pass), failedRuns: runs.filter((r) => !r.pass).length, failures };
}
