export type MachineKind = "primary" | "branch";
export type MachineStatus = "creating" | "running" | "hibernated" | "promoting" | "failed" | "deleting";

export interface Timings {
  captureMs?: number;
  copyMs?: number;
  createMs?: number;
  readyMs?: number;
  totalMs?: number;
}

export interface MachineView {
  id: string;
  kind: MachineKind;
  name: string;
  label?: string;
  parentId: string | null;
  originPointId?: string;
  status: MachineStatus;
  isWriter: boolean;
  machineId?: string;
  bootDiskId?: string;
  dataDiskId?: string;
  networkId?: string;
  networkName?: string;
  portId?: string;
  port?: number;
  address?: string;
  /** Public host + this machine's own port (no password); the UI renders a masked endpoint from it. */
  endpoint?: { host: string; port: number };
  timings?: Timings;
  error?: string;
  createdAt: string;
  readyAt?: string;
  hibernatedAt?: string;
  promotedAt?: string;
  children: string[];
}

export interface Check {
  id: string;
  label: string;
  expected: string;
  actual: string;
  pass: boolean;
  note?: string;
}

export interface ChecksResponse {
  machineId: string;
  at: string;
  checks: Check[];
  error?: string;
}

export interface LoadSample {
  /** Wall-clock time the transaction committed, epoch milliseconds. */
  at: number;
  /** Transaction latency in milliseconds. */
  ms: number;
}

export interface LoadFailureSample {
  at: number;
  error: string;
}

export interface LoadPhaseStats {
  fromMs: number;
  toMs: number;
  committed: number;
  failed: number;
  p50Ms: number | null;
  p95Ms: number | null;
  /** Longest gap between consecutive commits inside this phase; null when fewer than two commits. */
  maxGapMs: number | null;
  failures: LoadFailureSample[];
}

export interface LoadStats {
  running: boolean;
  startedAt: string;
  updatedAt: string;
  committed: number;
  failed: number;
  rolledBack: number;
  ratePerSec: number;
  p50Ms: number | null;
  p95Ms: number | null;
  maxGapMs?: number | null;
  failures?: LoadFailureSample[];
  seconds?: number;
}

export interface SqlRequest {
  sql: string;
}

export interface SqlResponse {
  command: string;
  columns: string[];
  rows: Record<string, unknown>[];
  rowCount: number;
  durationMs: number;
}

export interface ForkRequest {
  parentId?: string;
  label?: string;
}

export interface ApiError {
  error: { code: string; message: string; detail?: unknown };
}

export interface ClusterInfo {
  reachable: boolean;
  version?: string;
  build?: string;
  nodes?: number;
  workers?: number;
  error?: string;
}

export interface EvidenceSummary {
  runId: string;
  finishedAt: string;
  pass: boolean;
  readyMs: number;
  baselineMs: number;
  speedRatio: number;
  failedTx: number;
  checksPassed: number;
  checksTotal: number;
}

export interface EventView {
  id: number;
  at: string;
  machineId: string | null;
  kind: string;
  data: unknown;
}

export interface PendingReleaseView {
  id: number;
  kind: "machine" | "port" | "disk" | "point";
  resourceId: string;
  reason: string | null;
  lastError: string | null;
  createdAt: string;
}

export interface DsnResponse {
  dsn: string;
  endpoint: "writer" | "own";
  host: string;
  port: number;
}

export interface StateResponse {
  writerId: string | null;
  /** Stable writer endpoint metadata (host + port, never the password). The full DSN is fetched on demand. */
  writerEndpoint?: { host: string; port: number };
  writerBlocked?: string | null;
  writerVerifiedAt?: string;
  pendingReleases: PendingReleaseView[];
  pendingReleaseCount: number;
  machines: MachineView[];
  events: EventView[];
  cluster: ClusterInfo;
  load: LoadStats | null;
  evidence: EvidenceSummary | null;
  busy: boolean;
  limits: { maxBranches: number };
  virtaxConfigured: boolean;
}

export interface EvidenceCheck {
  id: string;
  label: string;
  expected: string;
  actual: string;
  pass: boolean;
  note?: string;
}

export interface EvidenceResource {
  kind: string;
  id: string;
  name?: string;
  phase?: string;
}

export interface EvidenceEnvironment {
  region?: string;
  workerInstanceType?: string;
  controlInstanceType?: string;
  kernel?: string;
  virtaxBuild?: string;
  postgresVersion?: string;
  host?: string;
}

export interface EvidenceFixture {
  dbSizeBytes: number;
  accounts: number;
  transfers: number;
  events: number;
}

export interface EvidenceLoad {
  concurrency: number;
  committed: number;
  failed: number;
  rolledBack: number;
  p50Ms: number | null;
  p95Ms: number | null;
  maxGapMs?: number | null;
  failures?: LoadFailureSample[];
  phases?: {
    before: LoadPhaseStats;
    during: LoadPhaseStats;
    after: LoadPhaseStats;
  };
  warmupSeconds?: number;
  seconds?: number;
}

export interface EvidenceNegative {
  branchMaxTransferId: number;
  primaryMaxTransferIdAfter: number;
  preMarkerOnBranch: boolean;
  postMarkerOnBranch: boolean;
  branchTokenOnWriter: boolean;
  branchTokenOnSiblings: boolean;
  passed: boolean;
}

export interface EvidenceContinuity {
  parentStartBefore: string;
  parentStartAfter: string;
  branchStart: string;
  method: string;
  passed: boolean;
}

export interface EvidenceRun {
  run: number;
  condition: "cold" | "warm";
  pass: boolean;
  timings: Timings & { totalMs: number };
  readyMs: number;
  /** fork.requested event time to fork.ready event time (the user-perceived wait). */
  clickToWritableMs: number;
  requestedToCaptureMs: number;
  captureToReadyMs: number;
  baselineMs: number;
  speedRatio: number;
  failedTx: number;
  postmasterStart: string;
  continuity: EvidenceContinuity;
  load: EvidenceLoad;
  negative: EvidenceNegative;
  checks: EvidenceCheck[];
  resources: EvidenceResource[];
  captureStartAt: string;
  readyAt: string;
  error?: string;
}

export interface EvidenceDirectControlRun {
  run: number;
  ok: boolean;
  totalMs: number;
  phases: { captureMs: number; copyMs: number; createMs: number; readyMs: number };
  error?: string;
}

export interface EvidenceDirectControl {
  method: string;
  caveat: string;
  runs: EvidenceDirectControlRun[];
  minMs: number | null;
  medianMs: number | null;
  maxMs: number | null;
  failedRuns: number;
  load?: EvidenceLoad;
  error?: string;
}

export interface EvidenceFile {
  runId: string;
  startedAt: string;
  finishedAt: string;
  commit: string;
  pass: boolean;
  continuity?: EvidenceContinuity;
  fixture: EvidenceFixture;
  environment: EvidenceEnvironment;
  timings: Timings & { totalMs: number };
  baselineMs: number;
  baselineMethod: string;
  speedRatio: number;
  readyMs: number;
  clickToWritableMs?: number;
  failedTx: number;
  postmasterStart: string;
  load: EvidenceLoad;
  checks: EvidenceCheck[];
  resources: EvidenceResource[];
  negative: EvidenceNegative;
  caveats: string[];
  runs?: EvidenceRun[];
  /** 1-based index of the run whose results are the headline fields above (first failing run, else slowest run). */
  representativeRun?: number;
  /** One unmeasured point capture before run 1 that resets virtax's accumulated memory layer (disclosed). */
  warmup?: { captureMs: number; note: string };
  directSdkControl?: EvidenceDirectControl;
}
