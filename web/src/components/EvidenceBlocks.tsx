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
        <span className="label">Ready in</span>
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
        One run each on the same {fmtBytes(ev.fixture.dbSizeBytes)} dataset. Baseline: {ev.baselineMethod}. Fork: point capture + disk copies + machine start
        under live load ({ev.load.concurrency} writers).
        {ev.environment.region ? ` ${ev.environment.region}` : ""}
        {ev.environment.workerInstanceType ? `, ${ev.environment.workerInstanceType} nested` : ""}, Postgres {ev.environment.postgresVersion?.split(" ")[0] ?? "17"}.
      </p>
    </section>
  );
}

export function ChecksTable({ ev }: { ev: EvidenceFile }) {
  return (
    <section className="evidence-section" aria-label="Checks">
      <div className="evidence-section__head">
        <span className="label">Checks</span>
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
    ["Fork steps", `capture ${ev.timings.captureMs} ms · copy ${ev.timings.copyMs} ms · start ${ev.timings.createMs} ms · first SQL ${ev.timings.readyMs} ms`],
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
