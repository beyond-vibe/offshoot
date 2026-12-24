import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChecksResponse, MachineView, StateResponse } from "../../../shared/src/types.ts";
import type { PageProps } from "../App.tsx";
import { api, ApiRequestError, checkErrorMessage } from "../api.ts";
import { Rail, displayName } from "../components/Rail.tsx";
import { Stage } from "../components/Stage.tsx";
import { Toast, type ToastState } from "../components/Toast.tsx";
import { DsnDialog } from "../components/ConfirmDialog.tsx";
import { copyText } from "../clipboard.ts";

interface CheckState {
  loading: boolean;
  data?: ChecksResponse;
  error?: string;
}

const ACTIVE = new Set(["creating", "running", "hibernated", "promoting"]);

function errorMessage(e: unknown): string {
  if (e instanceof ApiRequestError) return e.message;
  return (e as Error)?.message ?? "Request failed";
}

export function WorkspacePage({ state, error, refresh }: PageProps) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [checks, setChecks] = useState<Record<string, CheckState>>({});
  const [toast, setToast] = useState<ToastState | null>(null);
  const [forking, setForking] = useState(false);
  const [reconciling, setReconciling] = useState(false);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [dsnDialog, setDsnDialog] = useState<{ dsn: string; label: string } | null>(null);
  const checksSeq = useRef<Record<string, number>>({});

  const showToast = useCallback((message: string, kind: "info" | "fail" = "info") => {
    setToast({ id: Date.now() + Math.random(), message, kind });
  }, []);

  const machines = state?.machines ?? [];
  const selected = useMemo(() => machines.find((m) => m.id === selectedId) ?? null, [machines, selectedId]);

  useEffect(() => {
    if (!state) return;
    if (selectedId) {
      if (machines.some((m) => m.id === selectedId)) {
        if (pendingId === selectedId) setPendingId(null);
        return;
      }
      if (pendingId === selectedId) return; // the new branch row has not reached this state snapshot yet
    }
    const next = state.writerId ?? machines[0]?.id ?? null;
    setSelectedId(next);
  }, [state, machines, selectedId, pendingId]);

  const loadChecks = useCallback(async (id: string) => {
    // A newer load for the same machine (for example after reset) wins; stale responses are ignored.
    const seq = (checksSeq.current[id] ?? 0) + 1;
    checksSeq.current[id] = seq;
    // Keep the previous error (and data) visible while retrying so the Retry button stays mounted and focused.
    setChecks((prev) => ({ ...prev, [id]: { ...prev[id], loading: true } }));
    try {
      const data = await api.checks(id);
      if (checksSeq.current[id] !== seq) return;
      setChecks((prev) => ({ ...prev, [id]: { loading: false, data } }));
    } catch (e) {
      if (checksSeq.current[id] !== seq) return;
      setChecks((prev) => ({ ...prev, [id]: { loading: false, data: prev[id]?.data, error: checkErrorMessage(e) } }));
    }
  }, []);

  const selectedStatus = selected?.status;
  const selectedReadyAt = selected?.readyAt;
  useEffect(() => {
    if (!selectedId || selectedStatus !== "running") return;
    void loadChecks(selectedId);
  }, [selectedId, selectedStatus, selectedReadyAt, loadChecks]);

  const writer = machines.find((m) => m.id === state?.writerId) ?? null;
  const activeBranches = machines.filter((m) => m.kind === "branch" && ACTIVE.has(m.status)).length;

  const forkParent: MachineView | null = selected && selected.id !== state?.writerId ? selected : writer;
  const forkReason = useMemo(() => {
    if (!state) return "Loading…";
    if (!writer) return "No primary database yet.";
    if (state.writerBlocked) return "Writer state is blocked — reconcile first";
    if (state.busy || forking) return "Fork in progress…";
    if (!forkParent) return "Pick a database to fork from.";
    if (forkParent.status !== "running") return `${displayName(forkParent)} is ${forkParent.status} — pick a running database`;
    if (activeBranches >= state.limits.maxBranches) return `Branch limit ${state.limits.maxBranches} reached`;
    return null;
  }, [state, writer, forking, forkParent, activeBranches]);

  const forkLabel = forkParent && forkParent.id !== state?.writerId ? `Fork from ${displayName(forkParent)}` : "Fork from primary";

  const handleFork = useCallback(async () => {
    if (!forkParent || forkReason) return;
    setForking(true);
    try {
      const { id } = await api.fork(forkParent.id);
      setPendingId(id);
      setSelectedId(id);
      refresh();
      showToast(`Forking ${displayName(forkParent)} → ${id}`);
    } catch (e) {
      showToast(errorMessage(e), "fail");
      refresh();
    } finally {
      setForking(false);
    }
  }, [forkParent, forkReason, refresh, showToast]);

  const handleReconcile = useCallback(async () => {
    setReconciling(true);
    try {
      const res = await api.reconcile();
      refresh();
      const pending = res.pendingReleases ?? 0;
      const parts: string[] = [];
      if (res.writerOk === false) parts.push(`writer still blocked — ${res.writerBlocked ?? "see banner"}`);
      else parts.push("writer verified");
      if (pending > 0) parts.push(`${pending} release(s) still pending`);
      else if (res.released) parts.push(`${res.released} pending release(s) cleared`);
      showToast(`Reconcile: ${parts.join(" · ")}`, res.writerOk === false || pending > 0 ? "fail" : "info");
    } catch (e) {
      showToast(errorMessage(e), "fail");
    } finally {
      setReconciling(false);
    }
  }, [refresh, showToast]);

  const handleCopied = useCallback(
    (ok: boolean, what = "Copied") => showToast(ok ? `${what} to clipboard` : "Could not copy — select and copy manually", ok ? "info" : "fail"),
    [showToast],
  );

  const handleCopyDsn = useCallback(
    async (id: string, label: string) => {
      try {
        const res = await api.dsn(id);
        const ok = await copyText(res.dsn);
        if (ok) showToast(`${label} DSN copied`);
        else setDsnDialog({ dsn: res.dsn, label });
      } catch (e) {
        showToast(errorMessage(e), "fail");
      }
    },
    [showToast],
  );

  const closeDsnDialog = useCallback(() => setDsnDialog(null), []);

  if (!state) {
    return (
      <main className="workspace workspace--single">
        <section className="stage">
          <span className="label">Offshoot</span>
          <h1 className="stage__title" style={{ marginTop: 8 }}>
            {error ? "Waiting for the controller" : "Reading cluster…"}
          </h1>
          {error && (
            <>
              <p className="muted" style={{ marginTop: 8 }}>
                {error}
              </p>
              <button type="button" className="btn btn--ghost" style={{ marginTop: 16 }} onClick={refresh}>
                Retry
              </button>
            </>
          )}
        </section>
      </main>
    );
  }

  if (machines.length === 0) {
    return (
      <main className="workspace workspace--single">
        <section className="stage empty-state">
          <span className="label">Not configured</span>
          <h1 className="empty-state__title">No primary database yet.</h1>
          <pre className="empty-state__cmd mono">pnpm setup:primary</pre>
          <p className="empty-state__body">
            This creates the Postgres machine, the writer port and the seeded dataset on the virtax cluster. It takes about two minutes the first time.
          </p>
          <button type="button" className="btn btn--ghost" onClick={refresh}>
            Retry
          </button>
        </section>
      </main>
    );
  }

  return (
    <main className="workspace">
      <Rail
        machines={machines}
        writerId={state.writerId}
        selectedId={selectedId}
        onSelect={setSelectedId}
        onFork={() => void handleFork()}
        forkLabel={forkLabel}
        forkDisabledReason={forkReason}
        forkBusy={forking}
      />
      <section className="stage">
        {(state.pendingReleaseCount ?? 0) > 0 && (
          <div className="pending-releases" role="status">
            <div>
              <span className="label">Cleanup pending · {state.pendingReleaseCount} resource(s)</span>
              <p className="mono">
                {state.pendingReleases
                  .slice(0, 3)
                  .map((r) => `${r.kind} ${r.resourceId}${r.lastError ? ` (${r.lastError})` : ""}`)
                  .join(" · ")}
                {state.pendingReleaseCount > 3 ? ` · +${state.pendingReleaseCount - 3} more` : ""}
              </p>
              <p className="pending-releases__hint">Some cluster resources could not be released. Reconcile retries them; the banner stays until none remain.</p>
            </div>
            <button type="button" className="btn btn--ghost btn--sm" onClick={() => void handleReconcile()} disabled={reconciling || state.busy}>
              {reconciling ? "Retrying…" : "Retry cleanup"}
            </button>
          </div>
        )}
        {state.writerBlocked && (
          <div className="writer-blocked" role="alert">
            <div>
              <span className="label">Writer blocked</span>
              <p className="mono">{state.writerBlocked}</p>
            </div>
            <button type="button" className="btn btn--ghost btn--sm" onClick={() => void handleReconcile()} disabled={reconciling || state.busy}>
              {reconciling ? "Reconciling…" : "Reconcile"}
            </button>
          </div>
        )}
        {selected ? (
          <Stage
            state={state}
            machine={selected}
            checks={checks[selected.id]?.data ?? null}
            checksLoading={!!checks[selected.id]?.loading}
            checksError={checks[selected.id]?.error ?? null}
            onRunChecks={() => void loadChecks(selected.id)}
            onFork={() => void handleFork()}
            forkDisabledReason={forkReason}
            onCopied={handleCopied}
            onCopyDsn={() => void handleCopyDsn(selected.id, selected.id === state.writerId ? "Writer" : "Branch")}
            refresh={refresh}
            toast={showToast}
            onDeleted={() => {
              setSelectedId(state.writerId ?? "primary");
              refresh();
            }}
            onSelect={setSelectedId}
          />
        ) : (
          <p className="muted">Select a database.</p>
        )}
      </section>
      <DsnDialog open={dsnDialog !== null} dsn={dsnDialog?.dsn ?? ""} label={dsnDialog?.label ?? "Database"} onClose={closeDsnDialog} />
      <Toast toast={toast} onDone={() => setToast(null)} />
    </main>
  );
}
