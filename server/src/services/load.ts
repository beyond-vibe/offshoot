import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { Pool } from "pg";
import type { LoadFailureSample, LoadPhaseStats, LoadSample, LoadStats } from "../../../shared/src/types.ts";

export interface LoadOptions {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
  concurrency?: number;
  seconds?: number;
  statsPath?: string;
  maxAccounts?: number;
}

export interface LoadSamples {
  commits: LoadSample[];
  failures: LoadFailureSample[];
}

export interface LoadPhaseWindows {
  before: [number, number];
  during: [number, number];
  after: [number, number];
}

export interface LoadHandle {
  /** Stop after the in-flight transaction of each worker finishes. Resolves with the final stats. */
  stop(): Promise<LoadStats>;
  /** Final stats; resolves when the run has stopped (by seconds or stop()). */
  done: Promise<LoadStats>;
  /** Latest snapshot. */
  stats(): LoadStats;
  /** Timestamped commit and failure samples (copies). */
  samples(): LoadSamples;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function percentile(sorted: number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Math.round(sorted[idx]! * 10) / 10;
}

/** Longest gap between consecutive commits (by timestamp); null when fewer than two commits. */
export function maxGapBetween(commits: LoadSample[]): number | null {
  if (commits.length < 2) return null;
  const sorted = [...commits].sort((a, b) => a.at - b.at);
  let max = 0;
  for (let i = 1; i < sorted.length; i++) max = Math.max(max, sorted[i]!.at - sorted[i - 1]!.at);
  return Math.round(max * 10) / 10;
}

/** Pure summary of samples in a half-open window [fromMs, toMs). */
export function summarizePhase(samples: LoadSamples, fromMs: number, toMs: number): LoadPhaseStats {
  const commits = samples.commits.filter((s) => s.at >= fromMs && s.at < toMs).sort((a, b) => a.at - b.at);
  const failures = samples.failures.filter((f) => f.at >= fromMs && f.at < toMs);
  const latencies = commits.map((c) => c.ms).sort((a, b) => a - b);
  return {
    fromMs,
    toMs,
    committed: commits.length,
    failed: failures.length,
    p50Ms: percentile(latencies, 50),
    p95Ms: percentile(latencies, 95),
    maxGapMs: maxGapBetween(commits),
    failures,
  };
}

/** Pure phase slicing: before capture, capture→ready, ready→stop. */
export function summarizeSamples(samples: LoadSamples, phases: LoadPhaseWindows): { before: LoadPhaseStats; during: LoadPhaseStats; after: LoadPhaseStats } {
  return {
    before: summarizePhase(samples, phases.before[0], phases.before[1]),
    during: summarizePhase(samples, phases.during[0], phases.during[1]),
    after: summarizePhase(samples, phases.after[0], phases.after[1]),
  };
}

function writeStats(path: string | undefined, stats: LoadStats): void {
  if (!path) return;
  try {
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.tmp`;
    writeFileSync(tmp, JSON.stringify(stats, null, 2) + "\n");
    renameSync(tmp, path);
  } catch {
    /* stats are best-effort telemetry; never fail the load for a write error */
  }
}

export function startLoad(options: LoadOptions): LoadHandle {
  const concurrency = Math.max(1, Math.min(options.concurrency ?? 8, 64));
  const maxAccounts = Math.max(100, options.maxAccounts ?? 20_000);
  const pool = new Pool({
    host: options.host,
    port: options.port,
    user: options.user,
    password: options.password,
    database: options.database,
    max: concurrency + 1,
  });

  const startedAtMs = Date.now();
  const startedAt = new Date(startedAtMs).toISOString();
  let committed = 0;
  let failed = 0;
  let rolledBack = 0;
  const latencies: number[] = [];
  const samples: LoadSamples = { commits: [], failures: [] };
  let ratePerSec = 0;
  let lastCommitted = 0;
  let stopping = false;
  let finished: LoadStats | null = null;
  let lastSnapshot: LoadStats;

  const snapshot = (running: boolean, seconds?: number): LoadStats => {
    const sorted = [...latencies].sort((a, b) => a - b);
    const stats: LoadStats = {
      running,
      startedAt,
      updatedAt: new Date().toISOString(),
      committed,
      failed,
      rolledBack,
      ratePerSec: Math.round(ratePerSec * 10) / 10,
      p50Ms: percentile(sorted, 50),
      p95Ms: percentile(sorted, 95),
      maxGapMs: maxGapBetween(samples.commits),
      failures: [...samples.failures],
      ...(seconds !== undefined ? { seconds } : {}),
    };
    lastSnapshot = stats;
    writeStats(options.statsPath, stats);
    return stats;
  };

  lastSnapshot = snapshot(true);
  const ticker = setInterval(() => {
    if (stopping) return;
    const delta = committed - lastCommitted;
    lastCommitted = committed;
    ratePerSec = delta;
    snapshot(true);
  }, 1000);
  ticker.unref?.();

  const worker = async (): Promise<void> => {
    const c = await pool.connect();
    try {
      while (!stopping) {
        const a = 1 + Math.floor(Math.random() * maxAccounts);
        let b = 1 + Math.floor(Math.random() * maxAccounts);
        if (b === a) b = (b % maxAccounts) + 1;
        const amount = 1 + Math.floor(Math.random() * 50);
        const t0 = performance.now();
        try {
          await c.query("BEGIN");
          await c.query(
            "UPDATE accounts SET balance = balance + CASE WHEN id = $1 THEN -$3::bigint ELSE $3::bigint END WHERE id IN ($1,$2)",
            [a, b, amount],
          );
          const ins = await c.query<{ id: string }>("INSERT INTO transfers(from_id, to_id, amount) VALUES ($1,$2,$3) RETURNING id", [a, b, amount]);
          await c.query("INSERT INTO events(transfer_id, payload) VALUES ($1, '{\"load\":true}'::jsonb)", [Number(ins.rows[0]?.id ?? 0)]);
          await c.query("COMMIT");
          committed++;
          const ms = performance.now() - t0;
          latencies.push(ms);
          samples.commits.push({ at: Date.now(), ms: Math.round(ms * 10) / 10 });
          if (latencies.length > 2000) latencies.shift();
        } catch (e) {
          failed++;
          samples.failures.push({ at: Date.now(), error: (e as Error)?.message ?? String(e) });
          try {
            await c.query("ROLLBACK");
            rolledBack++;
          } catch {
            /* connection may be dead; the next iteration surfaces it */
          }
          await sleep(25);
        }
      }
    } finally {
      c.release();
    }
  };

  const done: Promise<LoadStats> = (async () => {
    const workers = Array.from({ length: concurrency }, () => worker().catch(() => {}));
    if (options.seconds !== undefined) {
      await sleep(Math.max(0, options.seconds * 1000));
      stopping = true;
    }
    await Promise.all(workers);
    stopping = true;
    clearInterval(ticker);
    ratePerSec = 0;
    const elapsed = Math.round((Date.now() - startedAtMs) / 100) / 10;
    await pool.end().catch(() => {});
    finished = snapshot(false, elapsed);
    return finished;
  })();

  return {
    stop: async () => {
      stopping = true;
      return done;
    },
    done,
    stats: () => finished ?? lastSnapshot,
    samples: () => ({ commits: [...samples.commits], failures: [...samples.failures] }),
  };
}

/** Reads .offshoot/load-stats.json if present; marks a stale "running" file as stopped. */
export function readLoadStats(path: string): LoadStats | null {
  if (!existsSync(path)) return null;
  try {
    const stats = JSON.parse(readFileSync(path, "utf8")) as LoadStats;
    if (typeof stats.committed !== "number" || typeof stats.failed !== "number" || typeof stats.startedAt !== "string") return null;
    if (stats.running) {
      const updated = Date.parse(stats.updatedAt);
      if (!Number.isFinite(updated) || Date.now() - updated > 10_000) stats.running = false;
    }
    return stats;
  } catch {
    return null;
  }
}
