import { useCallback, useEffect, useState } from "react";
import type { EvidenceFile } from "../../../shared/src/types.ts";
import { REPO_URL } from "../../../shared/src/constants.ts";
import type { PageProps } from "../App.tsx";
import { api, ApiRequestError } from "../api.ts";
import { Toast, type ToastState } from "../components/Toast.tsx";
import {
  Caveats,
  ChecksTable,
  ComparisonBars,
  DirectControl,
  FactsList,
  ResourcesTable,
  RunsTable,
  VerdictBand,
  fmtBytes,
  fmtMs,
} from "../components/EvidenceBlocks.tsx";

type LoadState = { kind: "loading" } | { kind: "empty" } | { kind: "error"; message: string } | { kind: "ready"; ev: EvidenceFile };

export function EvidencePage({ state, refresh }: PageProps) {
  const [load, setLoad] = useState<LoadState>({ kind: "loading" });
  const [nonce, setNonce] = useState(0);
  const [toast, setToast] = useState<ToastState | null>(null);
  const summaryRunId = state?.evidence?.runId ?? null;

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const ev = await api.evidenceLatest();
        if (!cancelled) setLoad({ kind: "ready", ev });
      } catch (e) {
        if (cancelled) return;
        if (e instanceof ApiRequestError && e.code === "no-evidence") setLoad({ kind: "empty" });
        else setLoad({ kind: "error", message: (e as Error).message });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [summaryRunId, nonce]);

  const retry = useCallback(() => {
    setLoad({ kind: "loading" });
    setNonce((n) => n + 1);
    refresh();
  }, [refresh]);

  if (load.kind === "loading") {
    return (
      <main className="evidence">
        <span className="label">Evidence · recorded run</span>
        <h1>A running Postgres, forked mid-write.</h1>
        <p className="evidence__lede muted">Reading evidence…</p>
      </main>
    );
  }

  if (load.kind === "empty") {
    return (
      <main className="evidence">
        <span className="label">No evidence yet</span>
        <h1>Run the deciding test.</h1>
        <pre className="empty-state__cmd mono" style={{ marginTop: 16 }}>
          pnpm deciding-test
        </pre>
        <p className="evidence__lede">
          It forks the running primary under write load, compares the result with <span className="mono">pg_dump</span> +{" "}
          <span className="mono">pg_restore</span>, and writes <span className="mono">evidence/latest.json</span>.
        </p>
        <button type="button" className="btn btn--ghost" onClick={retry}>
          Check again
        </button>
      </main>
    );
  }

  if (load.kind === "error") {
    return (
      <main className="evidence">
        <span className="label">Evidence · recorded run</span>
        <h1>A running Postgres, forked mid-write.</h1>
        <div className="evidence__error panel" role="alert">
          <span className="label">Could not read evidence</span>
          <p>{load.message}</p>
          <button type="button" className="btn btn--ghost" onClick={retry}>
            Retry
          </button>
        </div>
      </main>
    );
  }

  const ev = load.ev;
  const finish = ev.finishedAt.replace("T", " ").replace(/\.\d+Z$/, " UTC");

  return (
    <main className="evidence">
      <div className="evidence__top">
        <div>
          <span className="label">Evidence · recorded run</span>
          <h1>A running Postgres, forked mid-write.</h1>
        </div>
        <div className="evidence__stamp-wrap" aria-hidden={ev.pass}>
          <span className={`stamp evidence-big-stamp ${ev.pass ? "stamp--pass" : "stamp--fail"}`}>{ev.pass ? "PASS" : "FAIL"}</span>
        </div>
      </div>

      <p className="evidence__lede">
        On {finish}, a {fmtBytes(ev.fixture.dbSizeBytes)} Postgres 17 database under live write load was forked into an isolated branch that answered SQL in{" "}
        <strong>{fmtMs(ev.readyMs)}</strong>; <span className="mono">pg_dump</span> + <span className="mono">pg_restore</span> of the same dataset took{" "}
        <strong>{fmtMs(ev.baselineMs)}</strong>. Recorded from commit <span className="mono">{ev.commit}</span>, run{" "}
        <span className="mono">{ev.runId}</span>.
        {ev.runs && ev.runs.length > 1 && (
          <>
            {" "}
            Across {ev.runs.length} product runs ({ev.runs.filter((r) => r.pass).length} passed; run 1 cold, later runs warm), the headline shows run{" "}
            {ev.representativeRun ?? "—"} ({ev.pass ? "the slowest run" : "the first failing run"}); every run is listed below.
          </>
        )}
      </p>

      <VerdictBand ev={ev} />
      <ComparisonBars ev={ev} />
      <RunsTable ev={ev} />
      <ChecksTable ev={ev} />
      <FactsList ev={ev} />
      <DirectControl ev={ev} />
      <ResourcesTable ev={ev} onCopied={(ok) => setToast({ id: Date.now(), message: ok ? "Copied to clipboard" : "Could not copy", kind: ok ? "info" : "fail" })} />
      <Caveats ev={ev} />

      <div className="evidence__actions">
        <a className="btn btn--ink" href={`/api/evidence/${encodeURIComponent(ev.runId)}/raw`}>
          Download JSON
        </a>
        <a className="btn btn--ghost" href={`/api/evidence/${encodeURIComponent(ev.runId)}`} target="_blank" rel="noreferrer">
          Open raw
        </a>
        <a className="btn btn--ghost" href={REPO_URL} target="_blank" rel="noreferrer">
          Repository ↗
        </a>
        <span className="evidence__snapshot mono">Recorded snapshot — the cluster is not left running.</span>
      </div>

      <Toast toast={toast} onDone={() => setToast(null)} />
    </main>
  );
}
