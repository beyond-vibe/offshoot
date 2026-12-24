import type { ChecksResponse, MachineView, StateResponse } from "../../../shared/src/types.ts";
import { Link } from "../router.tsx";
import { ChecksPanel } from "./ChecksPanel.tsx";
import { StateChip } from "./StateChip.tsx";
import { copyText } from "../clipboard.ts";

function fmtInt(n: number | string | undefined | null): string {
  if (n === undefined || n === null || !/^-?\d+$/.test(String(n))) return "—";
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

export function WriterStage(props: {
  state: StateResponse;
  machine: MachineView;
  checks: ChecksResponse | null;
  checksLoading: boolean;
  checksError: string | null;
  onRunChecks: () => void;
  onFork: () => void;
  forkDisabledReason: string | null;
  onCopied: (ok: boolean, what?: string) => void;
}) {
  const { state, machine, checks, checksLoading, checksError, onRunChecks, onFork, forkDisabledReason, onCopied } = props;
  const check = (id: string) => checks?.checks.find((c) => c.id === id);
  const ledger = check("ledger-total");
  const restartHistory = check("restart-history");
  const measuredStart = restartHistory?.actual ?? "unknown";
  const historyLine = restartHistory
    ? restartHistory.pass
      ? `unchanged since provisioning (${restartHistory.expected})`
      : `restarted since provisioning (was ${restartHistory.expected})`
    : checksError
      ? "start time unavailable — retry checks"
      : "reading measured start…";
  const load = state.load;
  const loadRunning = !!load?.running;

  return (
    <>
      <div className="stage__eyebrow">
        <span className="label">Writer · Postgres 17 · {machine.networkName ?? "network unknown"}</span>
      </div>
      <div className="stage__title-row">
        <div className="stage__title-left">
          <h1 className="stage__title">{machine.id === "primary" ? "primary" : machine.id}</h1>
          <span className="chip chip--branch">Writer</span>
          <StateChip status={machine.status} />
        </div>
        <div className="stage__title-actions">
          {state.writerDsn && (
            <button
              type="button"
              className="btn btn--ghost btn--sm"
              title="Copy the stable writer DSN (canonical endpoint)"
              onClick={async () => onCopied(await copyText(state.writerDsn ?? ""), "Writer DSN copied")}
            >
              Copy DSN
            </button>
          )}
        </div>
      </div>

      <section className="instrument" aria-label="Writer readout">
        <div className="instrument__cell">
          <span className="label label--stage">Ledger total</span>
          <span className="instrument__value">{ledger ? ledger.actual : "—"}</span>
          <span className="instrument__sub mono">
            sum(accounts.balance) · {ledger ? (ledger.pass ? "invariant holds" : "invariant FAILED") : "run checks"}
          </span>
        </div>
        <div className="instrument__cell">
          <span className="label label--stage">Commit rate</span>
          <span className="instrument__value">{loadRunning ? `${load?.ratePerSec ?? 0} /s` : "—"}</span>
          <span className="instrument__sub mono">
            {loadRunning
              ? `committed ${fmtInt(load?.committed)} · failed ${fmtInt(load?.failed)}`
              : load
                ? `Last run: ${fmtInt(load.committed)} committed · ${fmtInt(load.failed)} failed`
                : "No load running. Start it with pnpm load."}
          </span>
        </div>
        <div className="instrument__cell">
          <span className="label label--stage">Postgres started</span>
          <span className="instrument__value instrument__value--sm">{measuredStart}</span>
          <span className="instrument__sub mono">postmaster start time · measured live</span>
          <span className={`instrument__sub mono${restartHistory && !restartHistory.pass ? " instrument__sub--warn" : ""}`}>{historyLine}</span>
        </div>
      </section>

      {machine.error && (
        <p className="stage__error-line" role="alert">
          {machine.error}
        </p>
      )}

      <div className="stage__actions">
        <button type="button" className="btn btn--ghost" onClick={onFork} disabled={!!forkDisabledReason}>
          Fork from this database
        </button>
        <Link to="/evidence" className="btn btn--ghost">
          Evidence ↗
        </Link>
      </div>

      <ChecksPanel
        checks={checks}
        loading={checksLoading}
        error={checksError}
        onRun={onRunChecks}
        note="Checks compare the writer with its seeded ledger invariant and 1:1 event pairing; fork continuity is measured at capture (history of restarts since provisioning is shown above)."
      />

      <p className="stage__note">SQL runs on branches only. The writer stays read-only here.</p>

      {state.writerEndpoint && (
        <div className="dsn-line mono">
          <span className="label">Writer DSN</span>
          <code className="dsn-line__code">
            postgres://{encodeURIComponent("postgres")}:••••••@{state.writerEndpoint.host}:{state.writerEndpoint.port}/appdb
          </code>
          <span className="muted">stable writer port — Copy DSN copies the full string</span>
        </div>
      )}
    </>
  );
}
