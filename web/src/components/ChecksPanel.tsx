import { useEffect, useRef } from "react";
import type { ChecksResponse } from "../../../shared/src/types.ts";

function clockUtc(iso: string | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}:${String(d.getUTCSeconds()).padStart(2, "0")} UTC`;
}

export function ChecksPanel(props: {
  checks: ChecksResponse | null;
  loading: boolean;
  error: string | null;
  onRun: () => void;
  title?: string;
  note?: string;
}) {
  const { checks, loading, error, onRun, title = "Proof", note } = props;
  const retryRef = useRef<HTMLButtonElement>(null);
  const statusRef = useRef<HTMLParagraphElement>(null);
  const hadError = useRef(false);
  const passed = checks ? checks.checks.filter((c) => c.pass).length : 0;
  const total = checks ? checks.checks.length : 0;

  const status = error
    ? loading
      ? "Checks failed; retrying…"
      : "Checks failed — retry to try again."
    : loading
      ? checks
        ? "Re-running checks…"
        : "Running checks…"
      : checks
        ? `Last checked ${clockUtc(checks.at)} · ${passed}/${total} pass${total > 0 && passed === total ? " · all passed" : ""}`
        : "Checks have not run yet.";

  useEffect(() => {
    const wasError = hadError.current;
    if (error && !wasError && !loading) {
      // A check request failed: move keyboard focus to the inline Retry button and announce via the live status line.
      retryRef.current?.focus();
    }
    if (!error && !loading && checks && wasError) {
      // Recovered after an inline error: focus the live status line so the fresh result is announced.
      statusRef.current?.focus();
    }
    hadError.current = !!error;
  }, [error, loading, checks]);

  return (
    <section className="checks panel" aria-label={title} aria-busy={loading || undefined}>
      <div className="checks__head">
        <span className="label">{title}</span>
        <button type="button" className="btn btn--ghost btn--sm" onClick={onRun} disabled={loading}>
          {loading ? "Checking…" : "Re-run checks"}
        </button>
      </div>
      <p ref={statusRef} className="checks__status mono" role="status" aria-live="polite" aria-atomic="true" tabIndex={-1}>
        {status}
      </p>
      {error && (
        <div className="checks__error" role="group" aria-label="Check request error">
          <p>{error}</p>
          <button
            ref={retryRef}
            type="button"
            className="btn btn--ghost btn--sm"
            aria-disabled={loading || undefined}
            onClick={() => {
              if (!loading) onRun();
            }}
          >
            {loading ? "Retrying…" : "Retry"}
          </button>
        </div>
      )}
      {!error && loading && !checks && <p className="checks__empty">Running checks…</p>}
      {!error && checks && (
        <ul className="checks__list">
          {checks.checks.map((c) => (
            <li key={c.id} className="checks__row">
              <div className="checks__what">
                <span className="checks__name">{c.label}</span>
                <span className="checks__note mono">
                  expected {c.expected} · actual {c.actual}
                </span>
                {c.note && <span className="checks__note">{c.note}</span>}
              </div>
              <span className={`stamp ${c.pass ? "stamp--pass" : "stamp--fail"}`}>{c.pass ? "PASS" : "FAIL"}</span>
            </li>
          ))}
        </ul>
      )}
      {!error && !loading && !checks && <p className="checks__empty">Checks have not run yet.</p>}
      {note && <p className="checks__foot">{note}</p>}
    </section>
  );
}
