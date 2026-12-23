import type { ChecksResponse } from "../../../shared/src/types.ts";

export function ChecksPanel(props: {
  checks: ChecksResponse | null;
  loading: boolean;
  error: string | null;
  onRun: () => void;
  title?: string;
  note?: string;
}) {
  const { checks, loading, error, onRun, title = "Proof", note } = props;
  return (
    <section className="checks panel" aria-label={title}>
      <div className="checks__head">
        <span className="label">{title}</span>
        <button type="button" className="btn btn--ghost btn--sm" onClick={onRun} disabled={loading}>
          {loading ? "Checking…" : "Re-run checks"}
        </button>
      </div>
      {error && (
        <p className="checks__empty" role="alert">
          {error}
        </p>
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
