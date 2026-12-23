/**
 * T04 spike: fork a running Postgres 17 OCI machine on the real virtax cluster and verify
 * no-restart + invariant + isolation + hibernate/wake. Not product code.
 */
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { connect, GiB, type Disk, type DiskId, type Network, type OciMachine, type OciPoint, type PublicPort, type SecretStore } from "virtax";
import { Client, Pool } from "pg";

const ROOT = resolve(import.meta.dirname, "../..");
const SECRETS = resolve(ROOT, ".offshoot/secrets.json");
const KEEP = process.argv.includes("--keep");
const OUT = resolve(ROOT, "evidence/spike-fork.json");

if (existsSync(resolve(ROOT, ".env"))) process.loadEnvFile(resolve(ROOT, ".env"));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const t0 = () => performance.now();
const ms = (a: number) => Math.round(performance.now() - a);

function log(...a: unknown[]) {
  console.log("[spike]", ...a);
}

mkdirSync(dirname(SECRETS), { recursive: true });
let secrets: Record<string, string> = {};
if (existsSync(SECRETS)) secrets = JSON.parse(readFileSync(SECRETS, "utf8"));
const pgPassword = secrets.pgPassword ?? randomBytes(24).toString("hex");
if (!secrets.pgPassword) {
  secrets.pgPassword = pgPassword;
  writeFileSync(SECRETS, JSON.stringify(secrets, null, 2));
  chmodSync(SECRETS, 0o600);
}

const publicHost = process.env.OFFSHOOT_PUBLIC_HOST;
if (!process.env.VIRTAX_API || !process.env.VIRTAX_API_KEY || !publicHost) {
  throw new Error("VIRTAX_API, VIRTAX_API_KEY and OFFSHOOT_PUBLIC_HOST must be set (.env)");
}

const prefix = `offshoot-spike-${Date.now().toString(36)}`;
const labels = { offshoot: "spike" };
const report: Record<string, unknown> = { pass: false, prefix, startedAt: new Date().toISOString() };
const cleanup: Array<{ what: string; id: string }> = [];
const timings: Record<string, number> = {};
const checks: Record<string, boolean> = {};

const client = await connect();
const db = (port: number, timeout = 2000) =>
  new Client({ host: publicHost, port, user: "postgres", password: pgPassword, database: "appdb", connectionTimeoutMillis: timeout });

async function waitSql(port: number, timeoutMs = 60000): Promise<Client> {
  const started = t0();
  let last = "";
  while (ms(started) < timeoutMs) {
    const c = db(port, 1500);
    try {
      await c.connect();
      await c.query("SELECT 1");
      return c;
    } catch (e) {
      last = (e as Error).message;
      await c.end().catch(() => {});
      await sleep(150);
    }
  }
  throw new Error(`Postgres did not accept queries on ${publicHost}:${port} within ${timeoutMs} ms (${last})`);
}

async function q<T extends Record<string, unknown>>(c: Client, sql: string, params: unknown[] = []): Promise<T[]> {
  return (await c.query(sql, params)).rows as T[];
}

async function safeEnd(c: Client | undefined) {
  if (c) await c.end().catch(() => {});
}

let primary: OciMachine | undefined;
let branch: OciMachine | undefined;
let primaryPort: PublicPort | undefined;
let branchPort: PublicPort | undefined;
let point: OciPoint | undefined;
let store: SecretStore | undefined;
let primaryNet: Network | undefined;
let branchNet: Network | undefined;
const extraDisks: DiskId[] = [];
let pool: Pool | undefined;
let loadTimer: NodeJS.Timeout | undefined;
let load = { committed: 0, failed: 0 };

try {
  primaryNet = await client.network.create({ name: `${prefix}-primary`, labels });
  branchNet = await client.network.create({ name: `${prefix}-branches`, labels });
  store = await client.secret.createStore({
    name: `${prefix}-pg`,
    secrets: { POSTGRES_PASSWORD: pgPassword },
    labels,
  });
  cleanup.push({ what: "network primary", id: primaryNet.id }, { what: "network branches", id: branchNet.id }, { what: "secret store", id: store.id });

  log("creating Postgres 17 boot disk (docker.io/library/postgres:17)");
  const image = await client.image.oci("docker.io/library/postgres:17", { name: `${prefix}-boot`, labels });
  cleanup.push({ what: "disk image boot", id: image.disk });
  log("creating 10 GiB data disk");
  const dataDisk: Disk = await client.disk.create({ name: `${prefix}-data`, size: GiB(10), labels }, { wait: true });
  cleanup.push({ what: "disk primary data", id: dataDisk.id });

  const { device } = client.machine;
  log("creating primary Postgres machine");
  primary = await client.machine.create({
    name: `${prefix}-primary`,
    from: image,
    cpus: 2,
    memory: GiB(2),
    most: { cpus: 4, memory: GiB(4) },
    whenItEnds: "restart-on-failure",
    env: {
      POSTGRES_PASSWORD: client.secret.ref(store, "POSTGRES_PASSWORD"),
      POSTGRES_DB: "appdb",
      PGDATA: "/var/lib/postgresql/data/pgdata",
    },
    devices: [
      device.block({ name: "data", disk: dataDisk, mountAt: "/var/lib/postgresql/data" }),
      device.net({ name: "eth0", network: primaryNet }),
    ],
    labels,
  });
  cleanup.push({ what: "machine primary", id: primary.id });
  log("primary placed", primary.id);
  await client.machine.until(primary, "running");
  primaryPort = await client.port.allocate({
    range: "ports",
    protocol: "tcp",
    to: { machine: primary, net: "eth0", port: 5432 },
    name: `${prefix}-primary-port`,
    labels,
  });
  cleanup.push({ what: "port primary", id: primaryPort.id });
  log("primary port", primaryPort.address, primaryPort.port);

  const sql0 = t0();
  const primaryDb = await waitSql(primaryPort.port);
  log("primary accepted SQL after", ms(sql0), "ms");
  const version = (await q<{ v: string }>(primaryDb, "SELECT version() AS v"))[0]?.v;
  const pgStart0 = (await q<{ t: string }>(primaryDb, "SELECT extract(epoch from pg_postmaster_start_time())::bigint::text AS t"))[0]?.t;

  await primaryDb.query(`
    CREATE TABLE accounts (id int PRIMARY KEY, balance bigint NOT NULL);
    CREATE TABLE transfers (id bigserial PRIMARY KEY, from_id int NOT NULL, to_id int NOT NULL, amount bigint NOT NULL, created_at timestamptz DEFAULT clock_timestamp());
    INSERT INTO accounts SELECT g, 100000 FROM generate_series(1, 100) g;
  `);
  const EXPECTED = 100 * 100000;

  // Continuous invariant-preserving write load.
  pool = new Pool({ host: publicHost, port: primaryPort.port, user: "postgres", password: pgPassword, database: "appdb", max: 4 });
  const writeLoop = async () => {
    const c = await pool!.connect();
    try {
      while (loadTimer) {
        try {
          const a = 1 + Math.floor(Math.random() * 100);
          let b = 1 + Math.floor(Math.random() * 100);
          if (b === a) b = (b % 100) + 1;
          const amt = 1 + Math.floor(Math.random() * 50);
          await c.query("BEGIN");
          await c.query("UPDATE accounts SET balance = balance + CASE WHEN id = $1 THEN -$3::bigint ELSE $3::bigint END WHERE id IN ($1,$2)", [a, b, amt]);
          await c.query("INSERT INTO transfers(from_id, to_id, amount) VALUES ($1,$2,$3)", [a, b, amt]);
          await c.query("COMMIT");
          load.committed++;
        } catch {
          load.failed++;
          await c.query("ROLLBACK").catch(() => {});
        }
      }
    } finally {
      c.release();
    }
  };
  loadTimer = setInterval(() => {}, 1000);
  const loops = [writeLoop(), writeLoop(), writeLoop(), writeLoop()];
  await sleep(1200);
  const failedBefore = load.failed;

  log("capturing point while load is running");
  const cap = t0();
  point = await client.machine.capture(primary, { name: `${prefix}-point`, labels }, { wait: true });
  timings.captureMs = ms(cap);
  cleanup.push({ what: "point", id: point.id });
  log("point ready", point.id, "disks", point.disks, timings.captureMs, "ms");

  const copy = t0();
  const bootFrozen = point.disks.boot;
  const dataFrozen = point.disks.data;
  if (!bootFrozen || !dataFrozen) throw new Error("point does not list boot and data disks: " + JSON.stringify(point.disks));
  const [bootCopy, dataCopy] = await Promise.all([
    client.disk.copy(bootFrozen, { name: `${prefix}-branch-boot`, labels }, { wait: true }),
    client.disk.copy(dataFrozen, { name: `${prefix}-branch-data`, labels }, { wait: true }),
  ]);
  extraDisks.push(bootCopy.id, dataCopy.id);
  timings.copyMs = ms(copy);
  log("copied boot+data", timings.copyMs, "ms");

  const create = t0();
  const resume = await client.image.point(point, { disk: bootCopy });
  branch = await client.machine.create({
    name: `${prefix}-branch`,
    from: resume,
    devices: [
      device.block({ name: "data", disk: dataCopy, mountAt: "/var/lib/postgresql/data" }),
      device.net({ name: "eth0", network: branchNet }),
    ],
    labels,
  });
  cleanup.push({ what: "machine branch", id: branch.id });
  await client.machine.until(branch, "running");
  branchPort = await client.port.allocate({
    range: "ports",
    protocol: "tcp",
    to: { machine: branch, net: "eth0", port: 5432 },
    name: `${prefix}-branch-port`,
    labels,
  });
  cleanup.push({ what: "port branch", id: branchPort.id });
  timings.createMs = ms(create);
  log("branch placed and running on port", branchPort.address, branchPort.port, timings.createMs, "ms");

  const readyStart = t0();
  const branchDb = await waitSql(branchPort.port, 30000);
  timings.readyMs = ms(readyStart);
  timings.totalMs = timings.captureMs! + timings.copyMs! + timings.createMs! + timings.readyMs;
  log("branch accepted SQL; ready", timings.readyMs, "ms; total", timings.totalMs, "ms");

  const branchPgStart = (await q<{ t: string }>(branchDb, "SELECT extract(epoch from pg_postmaster_start_time())::bigint::text AS t"))[0]?.t;
  checks.postmaster_start_equal = !!pgStart0 && pgStart0 === branchPgStart;
  const branchTotal = (await q<{ t: string }>(branchDb, "SELECT SUM(balance)::bigint::text AS t FROM accounts"))[0]?.t;
  checks.invariant = branchTotal === String(EXPECTED);
  const primaryTotal = (await q<{ t: string }>(primaryDb, "SELECT SUM(balance)::bigint::text AS t FROM accounts"))[0]?.t;
  checks.primary_invariant = primaryTotal === String(EXPECTED);
  const branchMax = Number((await q<{ t: string }>(branchDb, "SELECT COALESCE(MAX(id),0)::text AS t FROM transfers"))[0]?.t);
  const primaryMax0 = Number((await q<{ t: string }>(primaryDb, "SELECT COALESCE(MAX(id),0)::text AS t FROM transfers"))[0]?.t);
  checks.point_in_time = branchMax <= primaryMax0;
  log("branch transfers", branchMax, "primary transfers", primaryMax0, "checks", checks);

  await branchDb.query("CREATE TABLE branch_probe (id int PRIMARY KEY, note text); INSERT INTO branch_probe VALUES (1, 'only here');");
  checks.probe_absent_on_primary = (await q(primaryDb, "SELECT to_regclass('branch_probe') AS r"))[0]?.r === null;
  checks.probe_present_on_branch = (await q<{ c: string }>(branchDb, "SELECT COUNT(*)::text AS c FROM branch_probe"))[0]?.c === "1";

  await safeEnd(primaryDb);
  await safeEnd(branchDb);

  checks.primary_failures_zero = load.failed - failedBefore === 0;

  // hibernate and wake on the branch
  log("hibernate/wake branch");
  await client.machine.hibernate(branch, { wait: true });
  await client.machine.wake(branch, { wait: true });
  const afterWake = await waitSql(branchPort.port, 30000);
  checks.wake_preserved_table = (await q<{ c: string }>(afterWake, "SELECT COUNT(*)::text AS c FROM branch_probe"))[0]?.c === "1";
  await safeEnd(afterWake);
  log("wake preserved data:", checks.wake_preserved_table);

  for (const [k, v] of Object.entries(checks)) if (!v) throw new Error(`spike check failed: ${k}`);

  report.pass = true;
  report.timings = timings;
  report.checks = checks;
  report.load = { ...load, failedBefore };
  report.ids = {
    point: point.id,
    primary: primary.id,
    branch: branch.id,
    primaryPort: primaryPort.id,
    branchPort: branchPort.id,
    primaryPortNumber: primaryPort.port,
    branchPortNumber: branchPort.port,
  };
  report.postgres = version;
  report.postmasterStartEpoch = pgStart0;
} catch (e) {
  report.error = (e as Error).stack ?? String(e);
  console.error("[spike] FAILED:", (e as Error).message);
  process.exitCode = 1;
} finally {
  clearInterval(loadTimer!);
  loadTimer = undefined;
  if (pool) await pool.end().catch(() => {});
  if (KEEP) log("keeping resources:", cleanup.map((c) => `${c.what}=${c.id}`).join(", "));
  else {
    log("cleaning up");
    const stopRemove = async (m: OciMachine | undefined) => {
      if (!m) return;
      await client.machine.stop(m.id, { force: true }).catch(() => {});
      await client.machine.until(m.id, "stopped", { signal: AbortSignal.timeout(30_000) }).catch(() => {});
      await client.machine.remove(m.id, { disks: "all" }).catch((e) => log("remove machine", (e as Error).message));
    };
    await stopRemove(branch);
    await stopRemove(primary);
    for (const p of [branchPort, primaryPort]) if (p) await client.port.release(p.id).catch((e) => log("release port", (e as Error).message));
    if (point) await client.point.remove(point.id).catch((e) => log("remove point", (e as Error).message));
    for (const d of extraDisks) await client.disk.remove(d).catch(() => {});
    for (const n of [branchNet, primaryNet]) if (n) await client.network.remove(n.id).catch((e) => log("remove network", (e as Error).message));
    if (store) await client.secret.removeStore(store.id).catch((e) => log("remove store", (e as Error).message));
  }
  await client.close().catch(() => {});
  mkdirSync(dirname(OUT), { recursive: true });
  report.finishedAt = new Date().toISOString();
  writeFileSync(OUT, JSON.stringify(report, null, 2) + "\n");
  if (report.pass) log("SPIKE PASS", JSON.stringify({ timings, checks, load }));
}
