/**
 * T11: the deciding test. Fork a running, loaded Postgres 17 primary on the real virtax cluster and
 * compare time-to-usable-branch with pg_dump/restore on the same dataset; prove invariants, no restart,
 * point-in-time boundary and isolation. Writes evidence/<runId>.json, latest.json and EVIDENCE.md.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { loadConfig, loadDotEnv, readSecrets, gitCommit, ROOT } from "../server/src/config.ts";
import { openDb } from "../server/src/db.ts";
import { State } from "../server/src/state.ts";
import { connectVirtax, createVirtaxOps, type VirtaxOps } from "../server/src/virtax/client.ts";
import { createPgOps, readFacts, readStartTime, hasMarker } from "../server/src/services/checks.ts";
import { startLoad, type LoadHandle } from "../server/src/services/load.ts";
import { deleteBranch, forkBranch, runChecks } from "../server/src/virtax/branches.ts";
import { OffshootError } from "../server/src/errors.ts";
import type { EvidenceCheck, EvidenceFile, EvidenceResource, Timings } from "../shared/src/types.ts";
import { PG_DB, PG_USER } from "../shared/src/constants.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const round1 = (n: number) => Math.round(n * 10) / 10;
const log = (...a: unknown[]) => console.log("[deciding-test]", ...a);

const BASELINE_CMD = `set -e
t0=$(date +%s%N)
PGPASSWORD="$POSTGRES_PASSWORD" pg_dump -Fc -h 127.0.0.1 -U postgres -d ${PG_DB} -f /tmp/offshoot-baseline.dump
PGPASSWORD="$POSTGRES_PASSWORD" dropdb -h 127.0.0.1 -U postgres --if-exists offshoot_baseline
PGPASSWORD="$POSTGRES_PASSWORD" createdb -h 127.0.0.1 -U postgres offshoot_baseline
PGPASSWORD="$POSTGRES_PASSWORD" pg_restore -h 127.0.0.1 -U postgres -d offshoot_baseline /tmp/offshoot-baseline.dump
PGPASSWORD="$POSTGRES_PASSWORD" psql -h 127.0.0.1 -U postgres -d offshoot_baseline -tAc "select 'RESTORED_TRANSFERS=' || count(*) from transfers"
PGPASSWORD="$POSTGRES_PASSWORD" dropdb -h 127.0.0.1 -U postgres offshoot_baseline
DUMP_BYTES=$(stat -c %s /tmp/offshoot-baseline.dump)
rm -f /tmp/offshoot-baseline.dump
t1=$(date +%s%N)
echo "BASELINE_MS=$(( (t1 - t0) / 1000000 ))"
echo "DUMP_BYTES=$DUMP_BYTES"`;

function runVx(args: string[]): string {
  const env = { ...process.env };
  try {
    return execFileSync("vx", args, { encoding: "utf8", env, timeout: 30_000 });
  } catch {
    const bin = join(homedir(), ".local/bin/vx");
    if (existsSync(bin)) return execFileSync(bin, args, { encoding: "utf8", env, timeout: 30_000 });
    throw new Error(`vx ${args[0]} failed`);
  }
}

function hostKernel(sshKey: string | undefined, host: string | undefined): string | undefined {
  if (!sshKey || !host) return undefined;
  try {
    return execFileSync(
      "ssh",
      ["-o", "BatchMode=yes", "-o", "UserKnownHostsFile=/dev/null", "-o", "StrictHostKeyChecking=no", "-o", "ConnectTimeout=5", "-i", sshKey, `ubuntu@${host}`, "uname -r"],
      { encoding: "utf8", timeout: 15_000 },
    ).trim();
  } catch {
    return undefined;
  }
}

function writeEvidenceMarkdown(ev: EvidenceFile): void {
  const fmtMs = (n: number) => `${(n / 1000).toFixed(2)} s`;
  const rows = ev.checks.map((c) => `| ${c.pass ? "PASS" : "FAIL"} | ${c.label} | ${c.expected} | ${c.actual} |`).join("\n");
  const resourceRows = ev.resources.map((r) => `| ${r.kind} | \`${r.id}\` | ${r.name ?? ""} | ${r.phase ?? ""} |`).join("\n");
  const md = `# Evidence — ${ev.runId}

**Result: ${ev.pass ? "PASS" : "FAIL"}.** A running Postgres 17 database, under live write load, was forked into an isolated, writable branch on a real virtax cluster and answered SQL in **${fmtMs(ev.readyMs)}** — while \`pg_dump\` + \`pg_restore\` of the same dataset took **${fmtMs(ev.baselineMs)}** (**${ev.speedRatio}×** slower).

- **Run:** ${ev.runId} · finished ${ev.finishedAt} · commit \`${ev.commit}\`
- **Cluster:** virtax ${ev.environment.virtaxBuild ?? "—"} on AWS ${ev.environment.region ?? "—"} · worker ${ev.environment.workerInstanceType ?? "—"} (EC2 nested virtualization) · control ${ev.environment.controlInstanceType ?? "—"} · host kernel ${ev.environment.kernel ?? "—"}
- **Database:** Postgres ${ev.environment.postgresVersion ?? "17"} · ${ev.fixture.accounts.toLocaleString("en-US")} accounts · ${ev.fixture.transfers.toLocaleString("en-US")} transfers · ${ev.fixture.events.toLocaleString("en-US")} events · ${(ev.fixture.dbSizeBytes / 1024 / 1024).toFixed(1)} MiB
- **Load:** ${ev.load.concurrency} concurrent writers · ${ev.load.committed.toLocaleString("en-US")} committed · ${ev.load.failed} failed · p50 ${ev.load.p50Ms ?? "—"} ms · p95 ${ev.load.p95Ms ?? "—"} ms
- **Files:** [JSON run](evidence/deciding-test-${ev.runId}.json) · [latest](evidence/latest.json) · [virtax resource dump](evidence/virtax-${ev.runId}.txt)

## Deciding test

**Question.** Can a running Postgres under live write load be forked into an isolated, consistent, writable branch ready for queries in about a second without restarting Postgres — and how does that compare with dump/restore?

**Baseline (load paused):** ${ev.baselineMethod}. Measured wall time **${ev.baselineMs} ms**.

**Fork (load running):** capture a virtax point of the running primary, copy its frozen boot and data disks (copy-on-write), create a branch machine from the point on the isolated \`offshoot-branches\` network, allocate a public port, wait for \`SELECT 1\`. Total **${ev.readyMs} ms** (capture ${ev.timings.captureMs ?? "—"} ms · copy ${ev.timings.copyMs ?? "—"} ms · start ${ev.timings.createMs ?? "—"} ms · first SQL ${ev.timings.readyMs ?? "—"} ms).

**Continuity reference:** ${ev.continuity ? `\`pg_postmaster_start_time()\` on the parent immediately before capture (${ev.continuity.parentStartBefore}) and after capture (${ev.continuity.parentStartAfter}), compared with the branch at readiness (${ev.continuity.branchStart}) — ${ev.continuity.passed ? "identical" : "MISMATCH"}.` : "not recorded in this run."} ${ev.continuity?.method ?? ""}

| Result | Check | Expected | Observed |
|---|---|---|---|
${rows}

**Negative case (fixture divergence witnesses).** 2 s after the branch was ready, the branch's highest transfer id was **${ev.negative.branchMaxTransferId.toLocaleString("en-US")}** while the writer had reached **${ev.negative.primaryMaxTransferIdAfter.toLocaleString("en-US")}**. The committed pre-capture marker was ${ev.negative.preMarkerOnBranch ? "present" : "ABSENT"} on the branch, the post-capture marker was ${ev.negative.postMarkerOnBranch ? "PRESENT (bad)" : "absent"} there, the unique branch token was ${ev.negative.branchTokenOnWriter ? "PRESENT (bad)" : "absent"} on the writer and ${ev.negative.branchTokenOnSiblings ? "PRESENT (bad)" : "absent"} on running siblings. Point-in-time and isolation: ${ev.negative.passed ? "PASS" : "FAIL"}.

## Virtax resources (from the run)

| Kind | ID | Name | Phase |
|---|---|---|---|
${resourceRows}

## Caveats

${ev.caveats.map((c) => `- ${c}`).join("\n")}

## Reproduce

\`\`\`sh
pnpm setup:primary
pnpm load --seconds 30     # or continuously, for the live UI
pnpm deciding-test
\`\`\`
`;
  writeFileSync(join(ROOT, "EVIDENCE.md"), md);
}

async function main(): Promise<void> {
  loadDotEnv();
  const config = loadConfig();
  if (!config.publicHost) throw new Error("OFFSHOOT_PUBLIC_HOST is not set (.env)");
  if (!config.virtaxConfigured) throw new Error("VIRTAX_API and VIRTAX_API_KEY are required (.env)");
  const password = readSecrets(config).pgPassword;
  if (!password) throw new Error("no Postgres password; run pnpm setup:primary first");

  const state = new State(openDb(config.dbPath));
  const client = await connectVirtax();
  const ops: VirtaxOps = createVirtaxOps(client);
  const sql = createPgOps({ host: config.publicHost, user: PG_USER, password, database: PG_DB });
  const deps = { ops, state, config, sql };

  const runId = new Date().toISOString().slice(0, 19).replace(/:/g, "-").toLowerCase() + "z";
  const startedAt = new Date().toISOString();
  const commit = gitCommit();
  const evidenceDir = join(ROOT, "evidence");
  mkdirSync(evidenceDir, { recursive: true });
  const outFile = join(evidenceDir, `deciding-test-${runId}.json`);
  const failedFile = join(evidenceDir, `failed-${runId}.json`);
  const loadStatsPath = join(config.dataDir, "load-stats.json");

  let load: LoadHandle | null = null;
  let branchId: string | undefined;

  try {
    const expectedTotal = state.getSetting("expected_total");
    if (state.getSetting("seeded") !== "1" || !expectedTotal) throw new Error("primary is not seeded; run pnpm setup:primary first");

    const writer = state.getWriter();
    const writerPortId = state.getSetting("writer_port_id");
    const canonicalWriterPort = Number(state.getSetting("writer_port"));
    if (!writer || writer.status !== "running" || !writer.machineId || !writerPortId || !Number.isFinite(canonicalWriterPort) || canonicalWriterPort <= 0) {
      throw new Error("no running writer; start the primary or promote a running branch first");
    }
    const writerPort = canonicalWriterPort;
    const liveWriterPort = await ops.getPort(writerPortId).catch(() => null);
    if (!liveWriterPort || liveWriterPort.to?.machineId !== writer.machineId) {
      throw new Error(
        `writer state is inconsistent: stable writer port ${writerPortId} targets ${liveWriterPort?.to?.machineId ?? "unknown"}, local writer is ${writer.id} (${writer.machineId}); run reconcile before measuring`,
      );
    }
    log(`run ${runId} against writer ${writer.id} (machine ${writer.machineId}, port ${writerPort})`);

    // fixture facts before the baseline
    const before = await readFacts(sql, writerPort);
    const [dbSizeRow] = await sql.query<{ bytes: string }>(writerPort, "SELECT pg_database_size(current_database())::text AS bytes");
    const [versionRow] = await sql.query<{ v: string }>(writerPort, "SELECT version() AS v");
    const fixture = {
      dbSizeBytes: Number(dbSizeRow?.bytes ?? state.getSetting("fixture_dataset_bytes") ?? 0),
      accounts: before.accounts,
      transfers: Number(before.transfers),
      events: Number(before.events),
    };
    log(`fixture: ${(fixture.dbSizeBytes / 1024 / 1024).toFixed(1)} MiB, ${fixture.transfers} transfers`);

    // ensure commits do not wait on WAL fsync for the synthetic load (fixture tuning; recorded in caveats)
    const [syncRow] = await sql.query<{ synchronous_commit: string }>(writerPort, "SHOW synchronous_commit");
    if (syncRow?.synchronous_commit !== "off") {
      await sql.query(writerPort, "ALTER SYSTEM SET synchronous_commit = off");
      await sql.query(writerPort, "SELECT pg_reload_conf()");
    }

    // --- fork under live load ---
    load = startLoad({
      host: config.publicHost,
      port: writerPort,
      user: PG_USER,
      password,
      database: PG_DB,
      concurrency: 8,
      statsPath: loadStatsPath,
    });
    await sleep(3000);
    const pre = load.stats();
    log(`load warmed: ${pre.committed} committed, ${pre.failed} failed`);

    log("forking under load...");
    const branch = await forkBranch(deps, { parentId: writer.id });
    branchId = branch.id;
    const timings: Timings = { ...(branch.timings ?? {}) };
    const totalMs = timings.totalMs ?? 0;
    log(`branch ${branch.id} ready: total ${totalMs} ms ${JSON.stringify(timings)}`);

    await sleep(2000);
    const during = load.stats();
    const failedWindow = during.failed - pre.failed;
    const committedWindow = during.committed - pre.committed;
    const finalLoad = await load.stop();
    load = null;
    log(`load window: +${committedWindow} committed, +${failedWindow} failed; run total ${finalLoad.committed} committed`);

    // --- baseline: dump + restore inside the writer machine, load now paused (measured after the fork so its writes do not add noise to the capture) ---
    const preBaseline = await readFacts(sql, writerPort);
    log("baseline: pg_dump -Fc + createdb + pg_restore inside the writer machine (load paused)");
    const baseOut = await ops.exec(writer.machineId, ["sh", "-lc", BASELINE_CMD], { user: "postgres", timeoutMs: 600_000 });
    if (baseOut.code !== 0) throw new Error(`baseline command failed (${baseOut.code}): ${baseOut.errors.slice(-600)}`);
    const baseMsMatch = /BASELINE_MS=(\d+)/.exec(baseOut.output);
    const restoredMatch = /RESTORED_TRANSFERS=(\d+)/.exec(baseOut.output);
    const dumpBytesMatch = /DUMP_BYTES=(\d+)/.exec(baseOut.output);
    if (!baseMsMatch || !restoredMatch) throw new Error(`could not parse baseline output: ${baseOut.output.slice(-500)}`);
    const baselineMs = Number(baseMsMatch[1]);
    if (Number(restoredMatch[1]) !== Number(preBaseline.transfers)) {
      throw new Error(`baseline restored ${restoredMatch[1]} transfers, expected ${preBaseline.transfers}`);
    }
    log(`baseline ${baselineMs} ms (dump ${dumpBytesMatch ? (Number(dumpBytesMatch[1]) / 1048576).toFixed(1) + " MiB" : "—"}); restored rows match`);

    // --- checks on the branch and the writer ---
    if (!branch.port) throw new Error("branch has no port");
    const branchRow = state.getMachine(branch.id);
    if (!branchRow?.parentPgStartedAt) throw new Error("fork has no parent capture start reference");
    const branchStartNow = await readStartTime(sql, branch.port);
    const continuityPassed =
      branchRow.parentPgStartedAt === branchStartNow.epoch &&
      branchRow.parentPgStartedAfter === branchRow.parentPgStartedAt &&
      !!branchRow.parentPgStartedAt;
    const continuity = {
      parentStartBefore: branchRow.parentPgStartedText ?? branchRow.parentPgStartedAt,
      parentStartAfter: branchRow.parentPgStartedAfterText ?? branchRow.parentPgStartedAfter ?? "unknown",
      branchStart: branchStartNow.started,
      method: "pg_postmaster_start_time() on the parent immediately before and after capture, and on the branch once it accepts SQL.",
      passed: continuityPassed,
    };

    const uiChecks = await runChecks(deps, branch.id);
    const baseChecks = uiChecks.checks;
    const branchFacts = await readFacts(sql, branch.port);
    const writerFacts = await readFacts(sql, writerPort);

    const preToken = branchRow.witnessPreToken;
    const postToken = branchRow.witnessPostToken;
    const branchToken = branchRow.witnessBranchToken;
    if (!preToken || !postToken || !branchToken) {
      throw new Error("fixture divergence witness was not recorded (is the offshoot_marker table present on the writer?)");
    }
    const preMarkerOnBranch = await hasMarker(sql, branch.port, preToken);
    const postMarkerOnBranch = await hasMarker(sql, branch.port, postToken);
    const branchTokenOnWriter = await hasMarker(sql, writerPort, branchToken);
    let branchTokenOnSiblings = false;
    const siblingRows = state
      .listMachines()
      .filter((m) => m.id !== branch.id && m.kind === "branch" && m.status === "running" && !!m.port && m.parentId === branchRow.parentId);
    for (const sibling of siblingRows) {
      if (await hasMarker(sql, sibling.port!, branchToken)) branchTokenOnSiblings = true;
    }
    const branchMax = BigInt(branchFacts.max_transfer_id);
    const writerMax = BigInt(writerFacts.max_transfer_id);
    const negativePassed = branchMax < writerMax && preMarkerOnBranch && !postMarkerOnBranch && !branchTokenOnWriter && !branchTokenOnSiblings;

    const speedRatio = totalMs > 0 ? round1(baselineMs / totalMs) : 0;
    const extraChecks: EvidenceCheck[] = [
      {
        id: "continuity",
        label: "Parent and branch Postgres start times are identical",
        expected: `${continuity.parentStartBefore} before + after capture`,
        actual: `before ${continuity.parentStartBefore} · after ${continuity.parentStartAfter} · branch ${continuity.branchStart}`,
        pass: continuityPassed,
        note: "measured against the parent's real start time at capture, not the provisioning-time value",
      },
      {
        id: "ready",
        label: "Branch ready in under 5 s",
        expected: "<= 5000 ms",
        actual: `${totalMs} ms`,
        pass: totalMs > 0 && totalMs <= 5000,
        note: "capture start to first successful SELECT 1 on the branch",
      },
      {
        id: "speed",
        label: "At least 5× faster than dump/restore",
        expected: `>= 5× baseline (${baselineMs} ms)`,
        actual: `${speedRatio}×`,
        pass: speedRatio >= 5,
      },
      {
        id: "primary-failures",
        label: "Writer had 0 failed transactions during capture + fork",
        expected: "0 failed",
        actual: `${failedWindow} failed`,
        pass: failedWindow === 0,
        note: `${committedWindow} transactions committed during the window`,
      },
      {
        id: "negative",
        label: "Writes after capture are absent from the branch",
        expected: `branch max < writer max (writer ${writerMax})`,
        actual: `branch max ${branchMax}`,
        pass: negativePassed,
        note: "point-in-time snapshot, not a replica",
      },
    ];
    const checks: EvidenceCheck[] = [...baseChecks, ...extraChecks];
    const pass = checks.every((c) => c.pass);

    // --- collect virtax resource output before cleaning up ---
    const vxDump: string[] = [];
    const vx = (args: string[]) => {
      try {
        vxDump.push(`$ vx ${args.join(" ")}\n${runVx(args)}\n`);
      } catch (e) {
        vxDump.push(`$ vx ${args.join(" ")}\n(could not read: ${(e as Error).message})\n`);
      }
    };
    vx(["cluster", "version"]);
    vx(["node", "list"]);
    vx(["machine", "get", branch.machineId!]);
    vx(["point", "get", branch.originPointId!]);
    if (branch.bootDiskId) vx(["disk", "get", branch.bootDiskId]);
    if (branch.dataDiskId) vx(["disk", "get", branch.dataDiskId]);
    if (branch.portId) vx(["port", "get", branch.portId]);
    vx(["machine", "get", writer.machineId]);
    if (writerPortId) vx(["port", "get", writerPortId]);
    if (writer.portId && writer.portId !== writerPortId) vx(["port", "get", writer.portId]);
    writeFileSync(join(evidenceDir, `virtax-${runId}.txt`), vxDump.join("\n"));

    const resources: EvidenceResource[] = [
      { kind: "machine", id: branch.machineId!, name: branch.name, phase: "running (branch)" },
      { kind: "point", id: branch.originPointId!, name: `offshoot-${branch.id}-from-1`, phase: "ready" },
      ...(branch.bootDiskId ? [{ kind: "disk", id: branch.bootDiskId, name: "branch boot (COW copy)" }] : []),
      ...(branch.dataDiskId ? [{ kind: "disk", id: branch.dataDiskId, name: "branch data (COW copy)" }] : []),
      ...(branch.portId ? [{ kind: "port", id: branch.portId, name: `${branch.address}:${branch.port}`, phase: "branch public port" }] : []),
      ...(branch.networkId ? [{ kind: "network", id: branch.networkId, name: "offshoot-branches" }] : []),
      { kind: "machine", id: writer.machineId!, name: writer.name, phase: "running (writer)" },
      ...(writerPortId ? [{ kind: "port", id: writerPortId, name: `writer entry port :${writerPort}`, phase: "stable writer port" }] : []),
      ...(writer.portId && writer.portId !== writerPortId ? [{ kind: "port", id: writer.portId, name: `writer own port :${writer.port}` }] : []),
    ];

    // --- AWS environment info (no account id) ---
    let aws: { region?: string; worker?: { instanceType?: string; publicIp?: string }; control?: { instanceType?: string }; sshKey?: string } | null = null;
    try {
      const awsState = JSON.parse(readFileSync(join(ROOT, ".offshoot/aws-state.json"), "utf8"));
      aws = { region: awsState.region, worker: awsState.worker, control: awsState.control, sshKey: awsState.sshKey };
    } catch {
      aws = null;
    }
    const kernel = aws?.worker?.publicIp ? hostKernel(aws.sshKey, aws.worker.publicIp) : undefined;
    const pgVersionMatch = /^PostgreSQL (\d+(?:\.\d+)?)/.exec(versionRow?.v ?? "");
    const virtax = await ops.clusterInfo().catch(() => null);

    const evidence: EvidenceFile = {
      runId,
      startedAt,
      finishedAt: new Date().toISOString(),
      commit,
      pass,
      continuity,
      fixture,
      environment: {
        region: aws?.region,
        workerInstanceType: aws?.worker?.instanceType,
        controlInstanceType: aws?.control?.instanceType,
        kernel,
        virtaxBuild: virtax?.build,
        postgresVersion: pgVersionMatch ? pgVersionMatch[1] : undefined,
        host: "AWS EC2 (nested virtualization, one worker)",
      },
      timings: {
        captureMs: timings.captureMs ?? 0,
        copyMs: timings.copyMs ?? 0,
        createMs: timings.createMs ?? 0,
        readyMs: timings.readyMs ?? 0,
        totalMs,
      },
      baselineMs,
      baselineMethod: "pg_dump -Fc + createdb + pg_restore + row-count check, inside the writer machine with write load paused; temporary database dropped",
      speedRatio,
      readyMs: totalMs,
      failedTx: failedWindow,
      postmasterStart: continuity.parentStartBefore,
      load: {
        concurrency: 8,
        committed: finalLoad.committed,
        failed: finalLoad.failed,
        rolledBack: finalLoad.rolledBack,
        p50Ms: finalLoad.p50Ms,
        p95Ms: finalLoad.p95Ms,
        warmupSeconds: 3,
        seconds: finalLoad.seconds,
      },
      checks,
      resources,
      negative: {
        branchMaxTransferId: Number(branchMax),
        primaryMaxTransferIdAfter: Number(writerMax),
        preMarkerOnBranch,
        postMarkerOnBranch,
        branchTokenOnWriter,
        branchTokenOnSiblings,
        passed: negativePassed,
      },
      caveats: [
        "One run each; the fork was measured under live load and the baseline afterwards with the write load paused, on the same primary machine and dataset (the few hundred load-window transfers are included in the baseline dump).",
        "The baseline restores into a temporary database on the same Postgres instance and drops it; the fork starts a second machine from a virtax point with memory.",
        "Worker runs on AWS m8i.xlarge with EC2 nested virtualization; timings are not bare-metal figures and are not a promise for other hardware.",
        "Fixture data is synthetic. The load generator sets synchronous_commit=off on the primary for the fixture so transactions reflect row changes rather than WAL fsync latency.",
        `Baseline dump size was ${dumpBytesMatch ? (Number(dumpBytesMatch[1]) / 1048576).toFixed(1) + " MiB" : "not recorded"}.`,
      ],
    };

    writeFileSync(outFile, JSON.stringify(evidence, null, 2) + "\n");

    // --- cleanup the branch before accepting the run ---
    await deleteBranch(deps, branch.id).catch((e) => {
      log(`cleanup warning: ${(e as Error).message}`);
    });
    branchId = undefined;

    if (!pass) {
      const failed = checks.filter((c) => !c.pass).map((c) => `${c.id}: ${c.actual} (expected ${c.expected})`);
      writeFileSync(join(evidenceDir, `failed-${runId}.txt`), `checks failed:\n${failed.join("\n")}\n`);
      throw new Error(`deciding test checks failed: ${failed.join("; ")}`);
    }

    writeFileSync(join(evidenceDir, "latest.json"), JSON.stringify(evidence, null, 2) + "\n");
    writeEvidenceMarkdown(evidence);
    log(`PASS: ready ${totalMs} ms vs baseline ${baselineMs} ms (${speedRatio}×); checks ${checks.length}/${checks.length}; evidence/${`deciding-test-${runId}.json`}`);
  } catch (e) {
    const err = e instanceof OffshootError ? e : null;
    const message = err ? `${err.code}: ${err.message}` : (e as Error).message;
    console.error(`[deciding-test] FAILED: ${message}`);
    try {
      if (existsSync(outFile)) {
        const ev = JSON.parse(readFileSync(outFile, "utf8")) as EvidenceFile;
        ev.pass = false;
        writeFileSync(outFile, JSON.stringify(ev, null, 2) + "\n");
      } else {
        writeFileSync(failedFile, JSON.stringify({ runId, commit, startedAt, failedAt: new Date().toISOString(), error: message }, null, 2) + "\n");
      }
    } catch {
      /* diagnostic write is best effort */
    }
    process.exitCode = 1;
  } finally {
    if (load) await load.stop().catch(() => {});
    if (branchId) {
      await deleteBranch(deps, branchId).catch((e) => log(`cleanup failed: ${(e as Error).message}`));
    }
    await ops.close();
    await sql.close?.();
    state.close();
  }
}

main().catch((e) => {
  console.error(`[deciding-test] FAILED: ${(e as Error).message}`);
  process.exit(1);
});
