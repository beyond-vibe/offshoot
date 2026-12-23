import { useEffect, useState } from "react";
import type { SqlResponse } from "../../../shared/src/types.ts";
import { SQL_PRESETS } from "../../../shared/src/constants.ts";
import { api, ApiRequestError } from "../api.ts";

function cell(v: unknown): string {
  if (v === null || v === undefined) return "NULL";
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

export function SqlConsole(props: {
  machineId: string;
  onRan: () => void;
  toast: (message: string, kind?: "info" | "fail") => void;
}) {
  const { machineId, onRan, toast } = props;
  const [sql, setSql] = useState<string>(SQL_PRESETS[0].sql);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<SqlResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setSql(SQL_PRESETS[0].sql);
    setResult(null);
    setError(null);
    setRunning(false);
  }, [machineId]);

  const run = async () => {
    const text = sql.trim();
    if (!text || running) return;
    setRunning(true);
    setError(null);
    try {
      const res = await api.sql(machineId, text);
      setResult(res);
      setError(null);
      onRan();
    } catch (e) {
      setResult(null);
      setError(e instanceof ApiRequestError ? e.message : (e as Error).message);
      toast("SQL failed — see the error below", "fail");
      onRan();
    } finally {
      setRunning(false);
    }
  };

  return (
    <section className="sql" aria-label={`SQL on ${machineId}`}>
      <div className="sql__head">
        <span className="label">SQL on {machineId}</span>
        <div className="sql__presets" role="group" aria-label="SQL presets">
          {SQL_PRESETS.map((p) => (
            <button
              key={p.id}
              type="button"
              className={`sql__preset mono${sql === p.sql ? " sql__preset--on" : ""}`}
              onClick={() => {
                setSql(p.sql);
                setResult(null);
                setError(null);
              }}
              disabled={running}
            >
              {p.label}
            </button>
          ))}
        </div>
        <button type="button" className="btn btn--ink btn--sm" onClick={() => void run()} disabled={running || !sql.trim()}>
          {running ? "Running…" : "Run"}
        </button>
      </div>
      <textarea
        className="sql__editor mono"
        aria-label={`SQL to run on ${machineId}`}
        value={sql}
        onChange={(e) => setSql(e.target.value)}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
            e.preventDefault();
            void run();
          }
        }}
        rows={3}
        spellCheck={false}
        disabled={running}
      />
      {error && (
        <pre className="sql__error mono" role="alert">
          ERROR: {error}
        </pre>
      )}
      {result && (
        <div className="sql__result">
          <div className="sql__meta mono">
            <span>
              {result.command || "OK"} · {result.durationMs} ms · {result.rowCount} row{result.rowCount === 1 ? "" : "s"}
            </span>
            {result.rows.length < result.rowCount && <span className="muted">showing first {result.rows.length}</span>}
          </div>
          {result.columns.length > 0 && result.rows.length > 0 ? (
            <div className="table-wrap">
              <table className="data">
                <thead>
                  <tr>
                    {result.columns.map((c) => (
                      <th key={c}>{c}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {result.rows.map((row, i) => (
                    <tr key={i}>
                      {result.columns.map((c) => (
                        <td key={c}>{cell(row[c])}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="sql__done mono">{result.command || "Statement"} completed.</p>
          )}
        </div>
      )}
      <p className="sql__foot">Runs only on this branch. The writer is never touched. ⌘/Ctrl+Enter runs.</p>
    </section>
  );
}
