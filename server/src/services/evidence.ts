import { existsSync, readFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import type { EvidenceFile, EvidenceSummary } from "../../../shared/src/types.ts";
import { RUN_ID_RE } from "../../../shared/src/schemas.ts";
import type { Config } from "../config.ts";
import { OffshootError } from "../errors.ts";

function isEvidenceFile(value: unknown): value is EvidenceFile {
  if (!value || typeof value !== "object") return false;
  const e = value as Record<string, unknown>;
  return (
    typeof e.runId === "string" &&
    typeof e.pass === "boolean" &&
    typeof e.readyMs === "number" &&
    typeof e.baselineMs === "number" &&
    typeof e.speedRatio === "number" &&
    typeof e.failedTx === "number" &&
    typeof e.finishedAt === "string" &&
    Array.isArray(e.checks) &&
    typeof e.environment === "object" &&
    e.environment !== null &&
    typeof e.fixture === "object" &&
    e.fixture !== null &&
    typeof e.timings === "object" &&
    e.timings !== null &&
    typeof e.load === "object" &&
    e.load !== null &&
    Array.isArray(e.resources) &&
    typeof e.negative === "object" &&
    e.negative !== null
  );
}

function parseEvidence(raw: string, source: string): EvidenceFile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new OffshootError("bad-evidence", `${source} is not valid JSON`, 500);
  }
  if (!isEvidenceFile(parsed)) throw new OffshootError("bad-evidence", `${source} is not an Offshoot evidence file`, 500);
  return parsed;
}

export function readLatestEvidence(config: Config): EvidenceFile | null {
  if (!existsSync(config.latestEvidencePath)) return null;
  return parseEvidence(readFileSync(config.latestEvidencePath, "utf8"), "evidence/latest.json");
}

export function readEvidence(config: Config, runId: string): EvidenceFile {
  if (!RUN_ID_RE.test(runId)) throw new OffshootError("bad-run-id", "invalid evidence run id", 400);
  const dir = resolve(config.evidenceDir);
  const file = resolve(join(dir, `deciding-test-${runId}.json`));
  if (!file.startsWith(dir + sep)) throw new OffshootError("bad-run-id", "invalid evidence path", 400);
  if (!existsSync(file)) {
    // latest.json may name a run whose own file differs only by case; check it explicitly.
    const latest = readLatestEvidence(config);
    if (latest && latest.runId === runId) return latest;
    throw new OffshootError("no-such-evidence", `no evidence for run ${runId}`, 404);
  }
  const ev = parseEvidence(readFileSync(file, "utf8"), `evidence/deciding-test-${runId}.json`);
  if (ev.runId !== runId) throw new OffshootError("bad-evidence", "evidence run id does not match its file name", 500);
  return ev;
}

export function summarizeEvidence(ev: EvidenceFile): EvidenceSummary {
  return {
    runId: ev.runId,
    finishedAt: ev.finishedAt,
    pass: ev.pass,
    readyMs: ev.readyMs,
    baselineMs: ev.baselineMs,
    speedRatio: ev.speedRatio,
    failedTx: ev.failedTx,
    checksPassed: ev.checks.filter((c) => c.pass).length,
    checksTotal: ev.checks.length,
  };
}
