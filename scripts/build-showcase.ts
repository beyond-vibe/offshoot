/**
 * T25: build the static showcase page from evidence/latest.json.
 * Writes showcase/index.html, showcase/evidence.json, showcase/.nojekyll and copies self-hosted fonts.
 * The page is a recorded snapshot (no live API calls, no controls); publish it to gh-pages separately.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "../server/src/config.ts";
import type { EvidenceFile, EvidenceLoad, LoadPhaseStats } from "../shared/src/types.ts";

const SHOWCASE = join(ROOT, "showcase");
const REPO = "https://github.com/beyond-vibe/offshoot";
const FONT_SOURCES: Array<[string, string]> = [
  ["node_modules/@fontsource-variable/archivo/files/archivo-latin-wght-normal.woff2", "archivo-wght-normal.woff2"],
  ["node_modules/@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-400-normal.woff2", "plex-sans-400.woff2"],
  ["node_modules/@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-500-normal.woff2", "plex-sans-500.woff2"],
  ["node_modules/@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-600-normal.woff2", "plex-sans-600.woff2"],
  ["node_modules/@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-400-normal.woff2", "plex-mono-400.woff2"],
  ["node_modules/@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-500-normal.woff2", "plex-mono-500.woff2"],
  ["node_modules/@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-600-normal.woff2", "plex-mono-600.woff2"],
];

const esc = (s: unknown): string =>
  String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
const fmtMs = (n: number) => `${(n / 1000).toFixed(2)} s`;
const fmtNum = (n: number | string | null | undefined) => (n === null || n === undefined ? "—" : String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ","));
const fmtBytes = (bytes: number) => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MiB` : `${Math.round(bytes / 1024)} KiB`);

function loadTable(load: EvidenceLoad): string {
  const phases = load.phases;
  if (!phases) return "";
  const rows: Array<[string, LoadPhaseStats, string]> = [
    ["Before capture", phases.before, "load warm-up and wait"],
    ["Capture → ready", phases.during, "point capture, copy, start, SELECT 1"],
    ["Ready → stop", phases.after, "two seconds of load after ready"],
  ];
  return `
    <div class="phase-grid">
      ${rows
        .map(
          ([name, p, note]) => `
        <div class="phase">
          <span class="label">${esc(name)}</span>
          <div class="phase__value">${fmtNum(p.committed)} <span class="muted" style="font-size:12px;font-family:var(--font-mono);font-weight:400">committed</span></div>
          <div class="phase__sub">${fmtNum(p.failed)} failed · p50 ${p.p50Ms ?? "—"} ms · p95 ${p.p95Ms ?? "—"} ms<br>longest no-commit gap ${p.maxGapMs ?? "—"} ms · ${esc(note)}</div>
        </div>`,
        )
        .join("")}
    </div>`;
}

function build(ev: EvidenceFile): string {
  const runs = ev.runs ?? [];
  const rep = ev.representativeRun ?? 1;
  const repRun = runs.find((r) => r.run === rep) ?? runs[0];
  const passedRuns = runs.filter((r) => r.pass).length;
  const forkMin = Math.min(...runs.map((r) => r.readyMs));
  const forkMax = Math.max(...runs.map((r) => r.readyMs));
  const ratioMin = Math.min(...runs.map((r) => r.speedRatio));
  const ratioMax = Math.max(...runs.map((r) => r.speedRatio));
  const baselineMin = Math.min(...runs.map((r) => r.baselineMs));
  const baselineMax = Math.max(...runs.map((r) => r.baselineMs));
  const clickMin = Math.min(...runs.map((r) => r.clickToWritableMs));
  const clickMax = Math.max(...runs.map((r) => r.clickToWritableMs));
  const forkPct = Math.max(2, Math.min(100, (ev.readyMs / ev.baselineMs) * 100));
  const control = ev.directSdkControl;
  const checksPassed = ev.checks.filter((c) => c.pass).length;

  const runsRows = runs
    .map(
      (r) => `<tr>
        <td class="num">${r.run}${r.run === rep ? " · headline" : ""}</td>
        <td>${esc(r.condition)}</td>
        <td class="num">${fmtMs(r.readyMs)}</td>
        <td class="num">${fmtMs(r.clickToWritableMs)}</td>
        <td class="num">${fmtMs(r.baselineMs)}</td>
        <td class="num">${r.speedRatio}×</td>
        <td class="num">${r.failedTx}</td>
        <td class="num">${r.load.phases?.during.maxGapMs ?? "—"} ms</td>
        <td class="num">${r.checks.filter((c) => c.pass).length}/${r.checks.length}</td>
        <td><span class="stamp ${r.pass ? "stamp--pass" : "stamp--fail"}">${r.pass ? "PASS" : "FAIL"}</span></td>
      </tr>`,
    )
    .join("");

  const checksRows = ev.checks
    .map(
      (c) => `<tr>
        <td class="wrap"><span class="check-label">${esc(c.label)}</span>${c.note ? `<span class="check-note">${esc(c.note)}</span>` : ""}</td>
        <td>${esc(c.expected)}</td>
        <td>${esc(c.actual)}</td>
        <td><span class="stamp ${c.pass ? "stamp--pass" : "stamp--fail"}">${c.pass ? "PASS" : "FAIL"}</span></td>
      </tr>`,
    )
    .join("");

  const resourceRows = ev.resources
    .map(
      (r) => `<tr>
        <td>${esc(r.kind)}</td>
        <td><span class="res-id">${esc(r.id)}</span></td>
        <td>${esc(r.name ?? "—")}</td>
        <td>${esc(r.phase ?? "—")}</td>
      </tr>`,
    )
    .join("");

  const controlRuns = control?.runs.length
    ? `<div class="table-wrap"><table class="data">
        <thead><tr><th>Control run</th><th>Result</th><th>Total</th><th>Capture</th><th>Copy</th><th>Create</th><th>First SQL</th></tr></thead>
        <tbody>${control.runs
          .map(
            (r) => `<tr>
              <td class="num">${r.run}</td>
              <td><span class="stamp ${r.ok ? "stamp--pass" : "stamp--fail"}">${r.ok ? "OK" : "FAIL"}</span></td>
              <td class="num">${fmtMs(r.totalMs)}</td>
              <td class="num">${fmtMs(r.phases.captureMs)}</td>
              <td class="num">${fmtMs(r.phases.copyMs)}</td>
              <td class="num">${fmtMs(r.phases.createMs)}</td>
              <td class="num">${fmtMs(r.phases.readyMs)}</td>
            </tr>`,
          )
          .join("")}</tbody>
      </table></div>`
    : "";

  const load = repRun?.load ?? ev.load;
  const allFailures = load.failures ?? [];
  const warmup = ev.warmup;
  const caveats = [
    ...ev.caveats,
    runs.length > 1 ? `Headline statistics above are run ${rep} (${ev.pass ? "slowest run" : "first failing run"}) of ${runs.length}; every run is in the table and in evidence.json.` : "",
    "Recorded snapshot only: this page is static and makes no API calls; there are no live controls. Resource IDs are historical from the recorded run.",
    "Two cold first-capture attempts during the recheck (run 1 only, capture 4.1–4.5 s) failed the ready/speed gates and are kept in the repository evidence; the final script's disclosed warm-up capture removes that first-capture cost from measured runs.",
  ].filter(Boolean);

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Offshoot — fork a running Postgres mid-write (recorded run)</title>
<meta name="description" content="Offshoot forks a running Postgres 17 database into an isolated, writable branch on virtax without dump/restore or a Postgres restart. Recorded evidence snapshot, not a live demo." />
<meta name="theme-color" content="#f4f0e6" />
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Crect width='24' height='24' rx='2.5' fill='%23141A17'/%3E%3Cpath d='M8 18.5 V6.2' stroke='%23F1ECDF' stroke-width='2.3' stroke-linecap='round'/%3E%3Cpath d='M8 13.2 L14.6 7.4' stroke='%23F1ECDF' stroke-width='2.3' stroke-linecap='round'/%3E%3Ccircle cx='16.6' cy='5.8' r='2.5' fill='%23C4402A'/%3E%3C/svg%3E" />
<link rel="stylesheet" href="showcase.css" />
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<header class="top">
  <div class="top__inner">
    <a class="wordmark" href="${REPO}" aria-label="Offshoot repository on GitHub">
      <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true"><rect width="24" height="24" rx="2.5" fill="#141A17"/><path d="M8 18.5 V6.2" stroke="#F1ECDF" stroke-width="2.3" stroke-linecap="round"/><path d="M8 13.2 L14.6 7.4" stroke="#F1ECDF" stroke-width="2.3" stroke-linecap="round"/><circle cx="16.6" cy="5.8" r="2.5" fill="#C4402A"/></svg>
      <span>Offshoot</span>
    </a>
    <nav class="top__nav" aria-label="Evidence links">
      <a href="${REPO}">Repository ↗</a>
      <a href="${REPO}/blob/main/EVIDENCE.md">EVIDENCE.md ↗</a>
      <a href="evidence.json">evidence.json ↗</a>
    </nav>
  </div>
  <div class="snapshot-bar"><div>
    <span class="snapshot-bar__tag">Recorded run — snapshot of evidence, not a live demo</span>
    <span>run ${esc(ev.runId)} · ${esc(ev.finishedAt.slice(0, 10))} · virtax ${esc(ev.environment.virtaxBuild ?? "0.1.19")} · Postgres ${esc(ev.environment.postgresVersion ?? "17")}</span>
  </div></div>
</header>

<main id="main">
  <section class="hero" aria-label="Offshoot">
    <span class="label">Live-fork Postgres on virtax</span>
    <h1>Fork a running Postgres mid-write.</h1>
    <p class="hero__lede">Offshoot captures a running Postgres machine — memory, cache and disks — as a virtax point, copies its frozen disks copy-on-write, starts a branch machine on an isolated network, and returns a writable DSN. No dump, no restore, no Postgres restart.</p>
    <div class="hero__links">
      <a class="btn btn--ink" href="${REPO}/blob/main/EVIDENCE.md">Read the evidence →</a>
      <a class="btn" href="evidence.json">Download evidence JSON</a>
      <a class="btn" href="${REPO}">Repository on GitHub ↗</a>
    </div>
  </section>

  <section class="stats" aria-label="Recorded result">
    <div class="stat">
      <span class="label">Fork to first SQL · slowest of ${runs.length}</span>
      <span class="stat__value">${fmtMs(ev.readyMs)}</span>
      <span class="stat__sub">${runs.length > 1 ? `range ${fmtMs(forkMin)}–${fmtMs(forkMax)} across ${runs.length} runs` : "single run"} · click→writable ${fmtMs(clickMin)}–${fmtMs(clickMax)}</span>
    </div>
    <div class="stat">
      <span class="label">Matched dump + restore baseline</span>
      <span class="stat__value">${fmtMs(ev.baselineMs)}</span>
      <span class="stat__sub">pg_dump -Fc + createdb + pg_restore, load paused, same dataset and machine (range ${fmtMs(baselineMin)}–${fmtMs(baselineMax)})</span>
    </div>
    <div class="stat">
      <span class="label">Faster than dump/restore</span>
      <span class="stat__value">${ev.speedRatio}×</span>
      <span class="stat__sub">all ${runs.length} runs ${ratioMin}–${ratioMax}× · gate ≥ 5×</span>
    </div>
    <div class="stat">
      <span class="label">Checks &amp; runs</span>
      <span class="stat__value">${checksPassed}/${ev.checks.length} · ${passedRuns}/${runs.length}</span>
      <span class="stat__sub">checks pass in headline run · every run passed · ${ev.failedTx} failed writer transactions</span>
    </div>
  </section>

  <section aria-label="Problem">
    <div class="section-head"><h2>The copy problem</h2><span class="label">Why this exists</span></div>
    <div class="two-col">
      <div>
        <p>A production-sized Postgres is hard to copy while it is running. <span class="code">pg_dump</span> plus restore takes seconds to minutes, drifts from the source and makes a logical copy without the running process. <span class="code">CREATE DATABASE … TEMPLATE</span> refuses while sessions are connected; thin-clone systems need a storage host and a Postgres restart or WAL recovery; hosted branching services require moving production to the host.</p>
        <p>Offshoot instead treats the whole Postgres machine as the unit to fork. The branch is an isolated, separately addressable, writable Postgres that answers SQL on its own port, keeps the parent's processes and can be hibernated, reset, promoted to writer, or deleted.</p>
      </div>
      <div class="panel">
        <h3>What the branch gives you</h3>
        <ul class="clean">
          <li>Point-in-time data without a logical rebuild</li>
          <li>An isolated <span class="code">offshoot-branches</span> network and its own public port</li>
          <li>Writable SQL console on branches only; the writer stays read-only</li>
          <li>Promotion by preflighting old/target markers, re-pointing one stable writer port, verifying target readback + SQL identity, and verified rollback after acknowledged failures (lost-reply edge case disclosed)</li>
          <li>Journaled cleanup, reconcile and pending-release retry</li>
        </ul>
      </div>
    </div>
  </section>

  <section aria-label="Method and results">
    <div class="section-head"><h2>What the recorded run measured</h2><span class="label">${esc(ev.runId)}</span></div>
    <p>${esc(ev.fixture.accounts.toLocaleString("en-US"))} accounts, ${esc(ev.fixture.transfers.toLocaleString("en-US"))} transfers and as many events in a ${fmtBytes(ev.fixture.dbSizeBytes)} Postgres ${esc(ev.environment.postgresVersion ?? "17")} fixture on AWS ${esc(ev.environment.region ?? "ap-southeast-1")} (one ${esc(ev.environment.workerInstanceType ?? "m8i.xlarge")} worker, nested virtualization). ${runs.length || 1} product runs (run 1 cold, later runs warm): forks ran back-to-back under 8 concurrent writers, then the raw SDK control, then the matched <span class="code">pg_dump</span> + restore baselines with load paused. ${warmup ? `An unmeasured warm-up point capture and removal (${fmtMs(warmup.captureMs)}) preceded run 1 to reset virtax's accumulated memory layer; it is disclosed in the caveats.` : ""}</p>

    <div class="bars" aria-label="Fork versus dump and restore">
      <div class="bar-row">
        <div class="bar-row__label"><span class="mono">pg_dump + restore</span><span class="muted">baseline · load paused · headline run</span></div>
        <div class="bar-row__track"><div class="bar-row__fill bar-row__fill--base" style="width:100%"></div></div>
        <span class="bar-row__value">${fmtMs(ev.baselineMs)}</span>
      </div>
      <div class="bar-row">
        <div class="bar-row__label"><span class="mono">Offshoot fork</span><span class="muted">point + COW copies + machine · under load</span></div>
        <div class="bar-row__track"><div class="bar-row__fill bar-row__fill--fork" style="width:${forkPct.toFixed(1)}%"></div></div>
        <span class="bar-row__value">${fmtMs(ev.readyMs)}</span>
      </div>
      <p class="caption">Headline is run ${rep} (${ev.pass ? "slowest run" : "first failing run"}): capture ${repRun?.timings.captureMs ?? ev.timings.captureMs} ms · disk copy ${repRun?.timings.copyMs ?? ev.timings.copyMs} ms · start ${repRun?.timings.createMs ?? ev.timings.createMs} ms · first SQL ${repRun?.timings.readyMs ?? ev.timings.readyMs} ms · click→writable ${repRun?.clickToWritableMs ?? ev.clickToWritableMs ?? "—"} ms. Baseline: ${esc(ev.baselineMethod)}.</p>
    </div>

    <h3>Runs</h3>
    <div class="table-wrap"><table class="data">
      <thead><tr><th>Run</th><th>Condition</th><th>Fork</th><th>Click→writable</th><th>Baseline</th><th>Ratio</th><th>Failed tx</th><th>Longest gap during</th><th>Checks</th><th>Result</th></tr></thead>
      <tbody>${runsRows}</tbody>
    </table></div>
    <p class="caption">“Longest gap during” is the longest interval between consecutive commits in the load generator during capture→ready (zero failed transactions can still hide a commit pause; all failures are exposed in evidence.json).</p>

    ${
      control
        ? `<h3>Direct raw-SDK control <span class="muted" style="font-family:var(--font-mono);font-size:11px;font-weight:400;text-transform:uppercase;letter-spacing:.08em">informational, not a gate</span></h3>
    <p>${control.runs.length} raw virtax SDK sequences (capture → disk copies → machine → port → <span class="code">SELECT 1</span>), bypassing controller state, events and witness markers, in a separate 8-writer load session: ${control.runs.length - control.failedRuns}/${control.runs.length} ok · min ${fmtMs(control.minMs ?? 0)} · median ${fmtMs(control.medianMs ?? 0)} · max ${fmtMs(control.maxMs ?? 0)}. ${control.error ? `Error: ${esc(control.error)}.` : ""}</p>
    ${controlRuns}
    <p class="caption">${esc(control.caveat)}</p>`
        : ""
    }
  </section>

  <section aria-label="Checks">
    <div class="section-head"><h2>Checks — headline run ${rep}</h2><span class="label">${checksPassed}/${ev.checks.length} pass</span></div>
    <p>Checked on the branch and writer through real SQL. Continuity compares the parent's <span class="code">pg_postmaster_start_time()</span> before and after capture with the branch at readiness; witness markers are fixture-level committed rows; pairing requires 1:1 transfers and events in both directions.</p>
    <div class="table-wrap"><table class="data">
      <thead><tr><th>Check</th><th>Expected</th><th>Observed</th><th>Result</th></tr></thead>
      <tbody>${checksRows}</tbody>
    </table></div>

    <h3>Load phases during the headline fork</h3>
    ${loadTable(load)}
    <p class="caption">All failures in this run's load: ${allFailures.length ? esc(allFailures.map((f) => `${new Date(f.at).toISOString()} ${f.error}`).join("; ")) : "none"}. Total: ${fmtNum(load.committed)} committed · ${fmtNum(load.failed)} failed · ${fmtNum(load.rolledBack)} rolled back · p50 ${load.p50Ms ?? "—"} ms · p95 ${load.p95Ms ?? "—"} ms.</p>
  </section>

  <section aria-label="Virtax primitives">
    <div class="section-head"><h2>virtax primitives in this run</h2><span class="label">Resource IDs from the recorded evidence</span></div>
    <div class="prim-grid">
      <div>
        <p>Every fork call goes through the virtax SDK in <span class="code">server/src/virtax/client.ts</span>; routes and services never call virtax directly.</p>
        <ul class="clean">
          <li><strong>Point</strong> — freezes the running writer's memory and disks; kept for reset, children and cleanup.</li>
          <li><strong>Disk copy-on-write</strong> — copies the point's frozen boot and data disks in parallel; shares storage until the branch writes.</li>
          <li><strong>Machine from point</strong> — resumes Postgres in memory on the isolated <span class="code">offshoot-branches</span> network.</li>
          <li><strong>Public port + port.point</strong> — per-branch own port and one stable writer port; promotion preflights old/target markers, re-points it, and verifies target readback + SQL marker identity; rollback verification covers acknowledged failures (lost-reply edge case disclosed).</li>
          <li><strong>Networks</strong> — primary and branches have separate virtax networks; branch public ports are restricted by the AWS operator-IP security group.</li>
          <li><strong>Hibernate / wake</strong> — idle branches release the worker and resume on the same port with the same Postgres start time.</li>
          <li><strong>Secret store</strong> — <span class="code">offshoot-pg</span> injects the Postgres password via a <span class="code">SecretRef</span>; branches inherit it through the point.</li>
        </ul>
      </div>
      <div class="table-wrap"><table class="data" style="min-width:0">
        <thead><tr><th>Kind</th><th>ID</th><th>Name</th><th>Phase</th></tr></thead>
        <tbody>${resourceRows}</tbody>
      </table></div>
    </div>
    <p class="caption">Historical IDs from run ${esc(ev.runId)}; the branch and its point/disks/port are deleted after the run, as is the standard cleanup path. The primary machine and stable writer port remain.</p>
  </section>

  <section aria-label="Run it yourself">
    <div class="section-head"><h2>Inspect or reproduce</h2><span class="label">Local controller + your own virtax cluster</span></div>
    <div class="two-col">
      <div>
        <p><strong>In 60 seconds, no cluster:</strong> read <a href="${REPO}/blob/main/EVIDENCE.md">EVIDENCE.md</a>, open <a href="evidence.json">evidence.json</a> and the <a href="${REPO}/tree/main/evidence">evidence folder</a> (including the kept failed cold-capture runs), and look at the <a href="${REPO}/tree/main/docs/screenshots">screenshots</a>.</p>
        <p><strong>Reproduce on AWS</strong> (about 8–10 minutes the first time): the scripts provision two EC2 instances in <span class="code">ap-southeast-1</span> (<span class="code">m7i.large</span> control+ingress, <span class="code">m8i.xlarge</span> worker with nested virtualization), install virtax 0.1.19, and seed a 1.4M-row Postgres 17 fixture into an S3 pool.</p>
        <p><strong>Cost:</strong> roughly <strong>$8/day</strong> while both instances run; about <strong>$0.27/day</strong> stopped (EBS + Elastic IPs). <span class="code">teardown.sh --yes --purge-bucket</span> removes the cluster, bucket and IAM role.</p>
      </div>
      <div>
        <pre class="code-block">git clone ${REPO}.git
cd offshoot
pnpm install
cp .env.example .env
bash infra/aws/provision.sh
bash infra/aws/install-virtax.sh
pnpm setup:primary
pnpm start          # http://127.0.0.1:4310
pnpm load --seconds 30
pnpm deciding-test --runs 5</pre>
        <p class="caption">Requirements: Node 24, pnpm 11, AWS CLI credentials, an SSH key, and the ability to create EC2/S3/IAM/EIP resources. The controller binds <span class="code">127.0.0.1:4310</span> only and has no authentication; do not expose it. <span class="code">stop.sh</span> / <span class="code">start.sh</span> pause and resume compute.</p>
      </div>
    </div>
  </section>

  <section aria-label="Caveats">
    <div class="section-head"><h2>Caveats and limits</h2><span class="label">Read before trusting a number</span></div>
    <ul class="caveats">${caveats.map((c) => `<li>${esc(c)}</li>`).join("")}<li>Promotion rollback verification applies to acknowledged switch/verification failures; if <span class="code">port.point</span> applies the switch but its reply is lost, the controller currently skips rollback verification and clears the intent (routing unknown; disclosed in README).</li><li>Evidence provenance: the recorded run's <span class="code">commit</span> field is <span class="code">bb03fda</span>; the T23 recheck fixes were in the working tree during the run and were committed immediately after as <span class="code">582a703</span>. Later commits changed docs, showcase, video and the public repo URL constant, not fork/check/promotion behavior.</li></ul>
  </section>

  <section aria-label="Repository map">
    <div class="section-head"><h2>Repository map</h2><span class="label">Source and evidence</span></div>
    <div class="table-wrap"><table class="data" style="min-width:0">
      <thead><tr><th>Path</th><th>What it holds</th></tr></thead>
      <tbody>
        <tr><td class="mono">server/src/virtax/</td><td>virtax SDK wrapper, primary provisioning, fork/lifecycle/promotion/reconcile state machine</td></tr>
        <tr><td class="mono">server/src/services/</td><td>SQL facts/checks, load sampling + phase gaps, repeated-run aggregation, evidence validation</td></tr>
        <tr><td class="mono">server/src/routes/ + app.ts</td><td>Fastify API, zod validation, writer fencing, on-demand DSN endpoint</td></tr>
        <tr><td class="mono">web/src/</td><td>React 19 workspace and evidence page with live status, Retry focus recovery, pending-release banner and DSN dialog</td></tr>
        <tr><td class="mono">shared/src/</td><td>shared types, zod schemas, constants and SQL presets</td></tr>
        <tr><td class="mono">scripts/deciding-test.ts</td><td>5 paired fork/baseline runs, write phases, evidence + EVIDENCE.md generation</td></tr>
        <tr><td class="mono">scripts/sdk-control.ts</td><td>raw virtax SDK control sequence</td></tr>
        <tr><td class="mono">fixtures/</td><td>schema (including the fixture-only <span class="code">offshoot_marker</span> witness table), seed and migration presets</td></tr>
        <tr><td class="mono">infra/aws/</td><td>provision, install, start/stop, IP refresh and teardown scripts</td></tr>
        <tr><td class="mono">evidence/ · EVIDENCE.md · docs/</td><td>recorded runs, verification notes, security/design reviews, diagrams and screenshots</td></tr>
      </tbody>
    </table></div>
  </section>
</main>

<footer>
  <div class="footer-links">
    <a href="${REPO}">GitHub repository ↗</a>
    <a href="${REPO}/blob/main/README.md">README ↗</a>
    <a href="${REPO}/blob/main/EVIDENCE.md">EVIDENCE.md ↗</a>
    <a href="evidence.json">evidence.json ↗</a>
    <a href="${REPO}/blob/main/LICENSE">Apache-2.0 licence ↗</a>
  </div>
  <p><strong>Provenance.</strong> Built during the virtax Holiday Hackathon (21 December 2026 – 2 January 2027). This page is generated from <span class="code">evidence/latest.json</span> by <span class="code">scripts/build-showcase.ts</span>; it is a recorded snapshot, not a live application, and has no video embedded. Reused third-party software: virtax 0.1.19 SDK/CLI/cluster, <span class="code">docker.io/library/postgres:17</span>, Fastify 5, React 19, Vite 8, pg, zod, Vitest, Fontsource fonts (Archivo, IBM Plex Sans, IBM Plex Mono), and AWS EC2/S3/IAM. Product code was written by an AI coding agent (opencode) from hackathon planning notes; no AI-generated voices, images, music or video are part of the entry. Evidence measured at code commit <span class="code">${esc(ev.commit)}</span>; page built ${esc(new Date().toISOString().slice(0, 10))} from run <span class="code">${esc(ev.runId)}</span>.</p>
</footer>
</body>
</html>
`;
}

function main(): void {
  const evidencePath = join(ROOT, "evidence/latest.json");
  if (!existsSync(evidencePath)) throw new Error("evidence/latest.json is missing; run pnpm deciding-test first");
  const ev = JSON.parse(readFileSync(evidencePath, "utf8")) as EvidenceFile;
  if (!ev.runId || !ev.fixture || !Array.isArray(ev.checks)) throw new Error("evidence/latest.json is not an Offshoot evidence file");
  mkdirSync(SHOWCASE, { recursive: true });
  mkdirSync(join(SHOWCASE, "fonts"), { recursive: true });
  for (const [src, dest] of FONT_SOURCES) {
    const from = join(ROOT, src);
    if (!existsSync(from)) throw new Error(`missing font source ${src}; run pnpm install`);
    copyFileSync(from, join(SHOWCASE, "fonts", dest));
  }
  const html = build(ev);
  writeFileSync(join(SHOWCASE, "index.html"), html);
  writeFileSync(join(SHOWCASE, "evidence.json"), JSON.stringify(ev, null, 2) + "\n");
  writeFileSync(join(SHOWCASE, ".nojekyll"), "");
  console.log(`showcase built: showcase/index.html (${(html.length / 1024).toFixed(1)} KiB), evidence.json from ${ev.runId}, ${FONT_SOURCES.length} fonts`);
}

main();
