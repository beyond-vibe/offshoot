import type { EvidenceFile } from "../../../shared/src/types.ts";
import { CopyButton } from "./FactRow.tsx";

export const fmtMs = (ms: number) => `${(ms / 1000).toFixed(2)} s`;

export function fmtBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MiB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${bytes} B`;
}

export const fmtNum = (n: number | string | null | undefined) => {
  if (n === null || n === undefined) return "—";
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
};

export function VerdictBand({ ev }: { ev: EvidenceFile }) {
  return (
    <section className={`verdict${ev.pass ? "" : " verdict--fail"}`} aria-label="Verdict">
      {!ev.pass && <div className="verdict__fail">FAILED · one or more checks did not pass — see checks below</div>}
      <div className="verdict__cell">
        <span className="label">{ev.runs && ev.runs.length > 1 ? `Ready in · run ${ev.representativeRun ?? "—"}/${ev.runs.length}` : "Ready in"}</span>
        <span className="verdict__value">{fmtMs(ev.readyMs)}</span>
      </div>
      <div className="verdict__cell">
        <span className="label">Baseline</span>
        <span className="verdict__value">{fmtMs(ev.baselineMs)}</span>
      </div>
      <div className="verdict__cell">
        <span className="label">Faster</span>
        <span className="verdict__value">{ev.speedRatio}×</span>
      </div>
      <div className="verdict__cell">
        <span className="label">Writer tx failed</span>
        <span className="verdict__value">{ev.failedTx}</span>
      </div>
    </section>
  );
}

export function ComparisonBars({ ev }: { ev: EvidenceFile }) {
  const pct = ev.baselineMs > 0 ? Math.max(2, Math.min(100, (ev.readyMs / ev.baselineMs) * 100)) : 2;
  return (
    <section className="bars panel" aria-label="Comparison">
      <div className="bars__head">
        <span className="label">Same dataset, same machine</span>
        <span className="label mono">{fmtBytes(ev.fixture.dbSizeBytes)}</span>
      </div>
      <div className="bar-row">
        <div className="bar-row__label">
          <span className="mono">pg_dump + restore</span>
          <span className="muted">baseline, load paused</span>
        </div>
        <div className="bar-row__track">
          <div className="bar-row__fill bar-row__fill--base" style={{ width: "100%" }} />
        </div>
        <span className="bar-row__value mono">{fmtMs(ev.baselineMs)}</span>
      </div>
      <div className="bar-row">
        <div className="bar-row__label">
          <span className="mono">Offshoot fork</span>
          <span className="muted">point + COW disks, under load</span>
        </div>
        <div className="bar-row__track">
          <div className="bar-row__fill bar-row__fill--fork" style={{ width: `${pct}%` }} />
        </div>
        <span className="bar-row__value mono">{fmtMs(ev.readyMs)}</span>
      </div>
      <p className="bars__caption">
        {ev.runs && ev.runs.length > 1
          ? `${ev.runs.length} paired runs on the same ${fmtBytes(ev.fixture.dbSizeBytes)} dataset (headline is run ${ev.representativeRun ?? "—"}).`
          : `One run each on the same ${fmtBytes(ev.fixture.dbSizeBytes)} dataset.`}{" "}
        Baseline: {ev.baselineMethod}. Fork: point capture + disk copies + machine start under live load ({ev.load.concurrency} writers).
        {ev.environment.region ? ` ${ev.environment.region}` : ""}
        {ev.environment.workerInstanceType ? `, ${ev.environment.workerInstanceType} nested` : ""}, Postgres {ev.environment.postgresVersion?.split(" ")[0] ?? "17"}.
      </p>
    </section>
  );
}

export function RunsTable({ ev }: { ev: EvidenceFile }) {
  if (!ev.runs || ev.runs.length === 0) return null;
  const passed = ev.runs.filter((r) => r.pass).length;
  return (
    <section className="evidence-section" aria-label="Repeated runs">
      <div className="evidence-section__head">
        <span className="label">Runs{ev.runs.length > 1 ? ` · ${passed}/${ev.runs.length} passed · headline = run ${ev.representativeRun ?? "—"}` : ""}</span>
        <span className="label mono">first cold · rest warm</span>
      </div>
      <div className="table-wrap">
        <table className="data runs-table">
          <thead>
            <tr>
              <th>Run</th>
              <th>Condition</th>
              <th>Ready</th>
              <th>Baseline</th>
              <th>Ratio</th>
              <th>Failed tx</th>
              <th>Longest gap during</th>
              <th>Click→writable</th>
              <th>Checks</th>
              <th>Result</th>
            </tr>
          </thead>
          <tbody>
            {ev.runs.map((r) => (
              <tr key={r.run}>
                <td className="mono">{r.run}</td>
                <td>{r.condition}</td>
                <td className="mono">{r.readyMs} ms</td>
                <td className="mono">{fmtNum(r.baselineMs)} ms</td>
                <td className="mono">{r.speedRatio}×</td>
                <td className="mono">{r.failedTx}</td>
                <td className="mono">{r.load.phases?.during.maxGapMs ?? "—"} ms</td>
                <td className="mono">{r.clickToWritableMs} ms</td>
                <td className="mono">
                  {r.checks.filter((c) => c.pass).length}/{r.checks.length}
                </td>
                <td>
                  <span className={`stamp ${r.pass ? "stamp--pass" : "stamp--fail"} evidence-stamp`}>{r.pass ? "PASS" : "FAIL"}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export function DirectControl({ ev }: { ev: EvidenceFile }) {
  const c = ev.directSdkControl;
  if (!c) return null;
  return (
    <section className="evidence-section" aria-label="Direct SDK control">
      <div className="evidence-section__head">
        <span className="label">Direct virtax SDK control · informational, not a gate</span>
        <span className="label mono">
          {c.runs.length - c.failedRuns}/{c.runs.length} ok
        </span>
      </div>
      <p className="muted" style={{ fontSize: 13, lineHeight: 1.5 }}>
        Raw SDK capture → disk copy → machine → port → <span className="mono">SELECT 1</span>, bypassing controller state, events and witness markers.
        {c.runs.length > 0 ? ` Median ${c.medianMs ?? "—"} ms · min ${c.minMs ?? "—"} ms · max ${c.maxMs ?? "—"} ms.` : ""}
        {c.error ? ` Error: ${c.error}` : ""}
      </p>
      {c.runs.length > 0 && (
        <div className="table-wrap">
          <table className="data runs-table">
            <thead>
              <tr>
                <th>Run</th>
                <th>Result</th>
                <th>Total ms</th>
                <th>Capture ms</th>
                <th>Copy ms</th>
                <th>Create ms</th>
                <th>First SQL ms</th>
              </tr>
            </thead>
            <tbody>
              {c.runs.map((r) => (
                <tr key={r.run}>
                  <td className="mono">{r.run}</td>
                  <td>
                    <span className={`stamp ${r.ok ? "stamp--pass" : "stamp--fail"} evidence-stamp`}>{r.ok ? "OK" : "FAIL"}</span>
                  </td>
                  <td className="mono">{r.totalMs}</td>
                  <td className="mono">{r.phases.captureMs}</td>
                  <td className="mono">{r.phases.copyMs}</td>
                  <td className="mono">{r.phases.createMs}</td>
                  <td className="mono">{r.phases.readyMs}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="muted" style={{ fontSize: 12, lineHeight: 1.5, marginTop: 8 }}>
        {c.caveat}
      </p>
    </section>
  );
}

export function ChecksTable({ ev }: { ev: EvidenceFile }) {
  return (
    <section className="evidence-section" aria-label="Checks">
      <div className="evidence-section__head">
        <span className="label">
          Checks{ev.runs && ev.runs.length > 1 ? ` · run ${ev.representativeRun ?? "—"} of ${ev.runs.length}` : ""}
        </span>
        <span className="label mono">
          {ev.checks.filter((c) => c.pass).length}/{ev.checks.length} pass
        </span>
      </div>
      <div className="table-wrap">
        <table className="data">
          <thead>
            <tr>
              <th>Check</th>
              <th>Expected</th>
              <th>Observed</th>
              <th>Result</th>
            </tr>
          </thead>
          <tbody>
            {ev.checks.map((c) => (
              <tr key={c.id}>
                <td>
                  <span className="evidence-check__label">{c.label}</span>
                  {c.note && <span className="evidence-check__note">{c.note}</span>}
                </td>
                <td>{c.expected}</td>
                <td>{c.actual}</td>
                <td>
                  <span className={`stamp ${c.pass ? "stamp--pass" : "stamp--fail"} evidence-stamp`}>{c.pass ? "PASS" : "FAIL"}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export function FactsList({ ev }: { ev: EvidenceFile }) {
  const facts: Array<[string, string]> = [
    ["Cluster build", ev.environment.virtaxBuild ?? "—"],
    ["Region / instances", [ev.environment.region, ev.environment.workerInstanceType, ev.environment.controlInstanceType ? `control ${ev.environment.controlInstanceType}` : null].filter(Boolean).join(" · ") || "—"],
    ["Host kernel", ev.environment.kernel ?? "—"],
    ["Postgres", ev.environment.postgresVersion ?? "17"],
    ["Dataset", `${fmtBytes(ev.fixture.dbSizeBytes)} · ${fmtNum(ev.fixture.accounts)} accounts · ${fmtNum(ev.fixture.transfers)} transfers · ${fmtNum(ev.fixture.events)} events`],
    ["Load", `${ev.load.concurrency} writers · ${fmtNum(ev.load.committed)} committed · ${fmtNum(ev.load.failed)} failed · p50 ${ev.load.p50Ms ?? "—"} ms · p95 ${ev.load.p95Ms ?? "—"} ms`],
    ["Fork steps", `capture ${ev.timings.captureMs} ms · copy ${ev.timings.copyMs} ms · start ${ev.timings.createMs} ms · first SQL ${ev.timings.readyMs} ms${ev.clickToWritableMs !== undefined ? ` · click→writable ${ev.clickToWritableMs} ms` : ""}`],
    ...(ev.warmup ? [["Warm-up (unmeasured)", `point capture + removal before run 1 took ${ev.warmup.captureMs} ms · ${ev.warmup.note}`] as [string, string]] : []),
    ...(ev.load.phases
      ? [
          [
            "Load phases (headline)",
            `before ${ev.load.phases.before.committed} committed · during ${ev.load.phases.during.committed} · after ${ev.load.phases.after.committed} · failed during+after ${ev.load.phases.during.failed + ev.load.phases.after.failed} · longest gap during ${ev.load.phases.during.maxGapMs ?? "—"} ms · all failures ${ev.load.failures?.length ?? 0}`,
          ] as [string, string],
        ]
      : []),
    ...(ev.directSdkControl
      ? [
          [
            "Direct SDK control",
            `median ${ev.directSdkControl.medianMs ?? "—"} ms · min ${ev.directSdkControl.minMs ?? "—"} ms · max ${ev.directSdkControl.maxMs ?? "—"} ms · ${ev.directSdkControl.failedRuns} failed · informational only`,
          ] as [string, string],
        ]
      : []),
    ["Continuity reference", ev.continuity ? `parent before ${ev.continuity.parentStartBefore} · after ${ev.continuity.parentStartAfter} · branch ${ev.continuity.branchStart} · ${ev.continuity.passed ? "identical" : "MISMATCH"}` : `postmaster start ${ev.postmasterStart} (no capture reference recorded)`],
    ["Run", `${ev.runId} · finished ${ev.finishedAt} · commit ${ev.commit}`],
    [
      "Negative case",
      `branch max ${fmtNum(ev.negative.branchMaxTransferId)} vs writer max ${fmtNum(ev.negative.primaryMaxTransferIdAfter)} · pre-marker on branch: ${ev.negative.preMarkerOnBranch ? "yes" : "no"} · post-marker on branch: ${ev.negative.postMarkerOnBranch ? "yes (bad)" : "no"} · branch token on writer: ${ev.negative.branchTokenOnWriter ? "yes (bad)" : "no"} · on siblings: ${ev.negative.branchTokenOnSiblings ? "yes (bad)" : "no"} · ${ev.negative.passed ? "passed" : "failed"}`,
    ],
  ];
  return (
    <section className="evidence-section" aria-label="Run facts">
      <span className="label">Run facts</span>
      <dl className="facts-grid">
        {facts.map(([k, v]) => (
          <div key={k} className="facts-grid__row">
            <dt className="label">{k}</dt>
            <dd className="mono">{v}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

export function ResourcesTable({ ev, onCopied }: { ev: EvidenceFile; onCopied: (ok: boolean) => void }) {
  return (
    <section className="evidence-section" aria-label="Virtax resources">
      <span className="label">Virtax resources</span>
      <div className="table-wrap">
        <table className="data resources">
          <thead>
            <tr>
              <th>Kind</th>
              <th>ID</th>
              <th>Name</th>
              <th>Phase</th>
            </tr>
          </thead>
          <tbody>
            {ev.resources.map((r) => (
              <tr key={`${r.kind}-${r.id}`}>
                <td>{r.kind}</td>
                <td>
                  <span className="resource-id">
                    <span>{r.id}</span>
                    <CopyButton text={r.id} label={`Copy ${r.kind} id`} onCopied={onCopied} />
                  </span>
                </td>
                <td>{r.name ?? "—"}</td>
                <td>{r.phase ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export function Caveats({ ev }: { ev: EvidenceFile }) {
  return (
    <section className="evidence-section" aria-label="Caveats">
      <span className="label">Caveats</span>
      <ul className="caveats">
        {ev.caveats.map((c, i) => (
          <li key={i}>{c}</li>
        ))}
      </ul>
    </section>
  );
}
