import { useMemo, useState } from "react";
import type { ChecksResponse, MachineView, StateResponse } from "../../../shared/src/types.ts";
import { api, ApiRequestError } from "../api.ts";
import { ChecksPanel } from "./ChecksPanel.tsx";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import { EventsPanel } from "./EventsPanel.tsx";
import { SqlConsole } from "./SqlConsole.tsx";
import { StateChip } from "./StateChip.tsx";
import { TimingPanel } from "./TimingPanel.tsx";

type DialogKind = "promote" | "reset" | "delete";

function msg(e: unknown): string {
  return e instanceof ApiRequestError ? e.message : ((e as Error)?.message ?? "Request failed");
}

export function BranchStage(props: {
  state: StateResponse;
  machine: MachineView;
  checks: ChecksResponse | null;
  checksLoading: boolean;
  checksError: string | null;
  onRunChecks: () => void;
  onCopied: (ok: boolean, what?: string) => void;
  onCopyDsn: () => void;
  refresh: () => void;
  toast: (message: string, kind?: "info" | "fail") => void;
  onDeleted: () => void;
  onSelect: (id: string) => void;
}) {
  const { state, machine, checks, checksLoading, checksError, onRunChecks, onCopied, onCopyDsn, refresh, toast, onDeleted, onSelect } = props;
  const [dialog, setDialog] = useState<DialogKind | null>(null);
  const [working, setWorking] = useState(false);
  const events = useMemo(() => state.events.filter((e) => e.machineId === machine.id), [state.events, machine.id]);

  const ancestors = useMemo(() => {
    const chain: MachineView[] = [];
    let cur: MachineView | undefined = machine;
    const seen = new Set<string>();
    while (cur?.parentId && !seen.has(cur.parentId)) {
      seen.add(cur.parentId);
      const p = state.machines.find((m) => m.id === cur!.parentId);
      if (!p) break;
      chain.unshift(p);
      cur = p;
    }
    return chain;
  }, [state.machines, machine]);

  const blocked = state.writerBlocked ?? null;
  const busy = state.busy || working;
  const isBranch = machine.kind === "branch";
  const hasChildren = machine.children.length > 0;
  const name = machine.id;

  const blockedReason = blocked ? "Writer state is blocked — reconcile first" : null;
  const promoteReason = blockedReason ?? (busy ? "Operation in progress…" : machine.status !== "running" ? `${name} is ${machine.status} — only a running database can be promoted` : null);

  let hibernateReason: string | null = null;
  if (blockedReason) hibernateReason = blockedReason;
  else if (busy) hibernateReason = "Operation in progress…";
  else if (machine.status !== "running") hibernateReason = `${name} is ${machine.status}`;

  let resetReason: string | null = null;
  if (!isBranch) resetReason = "The primary has no origin point";
  else if (blockedReason) resetReason = blockedReason;
  else if (busy) resetReason = "Operation in progress…";
  else if (machine.status === "failed") resetReason = "A failed fork was cleaned up; delete it instead";
  else if (machine.status !== "running" && machine.status !== "hibernated") resetReason = `${name} is ${machine.status}`;
  else if (hasChildren) resetReason = `Has branches forked from it (${machine.children.join(", ")}); delete them first`;

  let deleteReason: string | null = null;
  if (!isBranch) deleteReason = "The primary cannot be deleted";
  else if (blockedReason) deleteReason = blockedReason;
  else if (busy) deleteReason = "Operation in progress…";
  else if (machine.status === "creating" || machine.status === "promoting" || machine.status === "deleting") deleteReason = `${name} is ${machine.status}; wait for it to finish`;
  else if (hasChildren) deleteReason = `Has branches forked from it (${machine.children.join(", ")}); delete them first`;

  const simple = async (action: "hibernate" | "wake") => {
    setWorking(true);
    try {
      await api[action](machine.id);
      toast(action === "hibernate" ? `Hibernated ${name}` : `Woke ${name}`);
      refresh();
    } catch (e) {
      toast(msg(e), "fail");
      refresh();
    } finally {
      setWorking(false);
    }
  };

  const confirmDialog = async () => {
    if (!dialog) return;
    setWorking(true);
    try {
      if (dialog === "promote") {
        await api.promote(machine.id);
        toast(`Writer is now ${name}`);
        setDialog(null);
        refresh();
        onRunChecks();
      } else if (dialog === "reset") {
        await api.reset(machine.id);
        toast(`Resetting ${name}`);
        setDialog(null);
        refresh();
        window.setTimeout(refresh, 700);
      } else {
        await api.remove(machine.id);
        toast(`Deleted ${name}`);
        setDialog(null);
        onDeleted();
        refresh();
      }
    } catch (e) {
      toast(msg(e), "fail");
      setDialog(null);
      refresh();
    } finally {
      setWorking(false);
    }
  };

  const dialogTitle = dialog === "promote" ? `Make ${name} the writer?` : dialog === "reset" ? `Reset ${name}?` : `Delete ${name}?`;
  const dialogBody =
    dialog === "promote" ? (
      <p>
        The stable writer endpoint will point at this branch. The old writer keeps running as an isolated branch on a new port. Queries on the old writer&apos;s
        own port are not merged: writes made there after the switch stay on the old branch, never on the new writer.
      </p>
    ) : dialog === "reset" ? (
      <p>
        Deleted and re-forked from its origin point (<span className="mono">{machine.originPointId ?? "—"}</span>). Data written to this branch is lost.
      </p>
    ) : (
      <p>The branch machine, its disks, its port and its origin point are removed. The writer and other branches are untouched.</p>
    );

  const asleep = machine.status === "hibernated";

  return (
    <>
      <div className="stage__eyebrow">
        <span className="label">
          {machine.networkName ? `${machine.networkName} · ` : ""}Lineage /{" "}
          {ancestors.map((a) => (
            <span key={a.id}>
              <button type="button" className="crumb" onClick={() => onSelect(a.id)}>
                {a.id}
              </button>{" "}
              /{" "}
            </span>
          ))}
          {name}
        </span>
      </div>

      <div className="stage__title-row">
        <div className="stage__title-left">
          <h1 className="stage__title">{name}</h1>
          <StateChip status={machine.status} />
          {machine.label && <span className="stage__label-chip mono">{machine.label}</span>}
        </div>
        <div className="stage__title-actions">
          {machine.endpoint && (
            <button
              type="button"
              className="btn btn--ghost btn--sm"
              title="Copy this branch's own-port DSN (private endpoint, not the writer endpoint)"
              onClick={onCopyDsn}
            >
              Copy DSN
            </button>
          )}
          {machine.status === "hibernated" ? (
            <button type="button" className="btn btn--ghost btn--sm" onClick={() => void simple("wake")} disabled={busy || !!blocked} title={blockedReason ?? (busy ? "Operation in progress…" : undefined)}>
              {working ? "Waking…" : "Wake"}
            </button>
          ) : isBranch ? (
            <button
              type="button"
              className="btn btn--ghost btn--sm"
              onClick={() => void simple("hibernate")}
              disabled={!!hibernateReason}
              title={hibernateReason ?? undefined}
            >
              Hibernate
            </button>
          ) : null}
          {isBranch && (
            <button type="button" className="btn btn--ghost btn--sm" onClick={() => setDialog("reset")} disabled={!!resetReason} title={resetReason ?? undefined}>
              Reset
            </button>
          )}
          {isBranch && (
            <button type="button" className="btn btn--danger btn--sm" onClick={() => setDialog("delete")} disabled={!!deleteReason} title={deleteReason ?? undefined}>
              Delete
            </button>
          )}
          <button
            type="button"
            className="btn btn--ink btn--sm"
            onClick={() => setDialog("promote")}
            disabled={!!promoteReason}
            title={promoteReason ?? undefined}
          >
            Promote to writer
          </button>
        </div>
      </div>

      <TimingPanel machine={machine} events={events} onCopied={onCopied} />

      <div className="branch-grid">
        {machine.status === "running" ? (
          <ChecksPanel
            checks={checks}
            loading={checksLoading}
            error={checksError}
            onRun={onRunChecks}
            note="Checks compare this branch with the writer's invariant and transfer boundary, the parent Postgres start at capture, and fixture pre/post/branch witness markers."
          />
        ) : asleep ? (
          <section className="checks panel" aria-label="Proof">
            <div className="checks__head">
              <span className="label">Proof</span>
              <button type="button" className="btn btn--ghost btn--sm" onClick={() => void simple("wake")} disabled={busy || !!blocked} title={blockedReason ?? undefined}>
                {working ? "Waking…" : "Wake"}
              </button>
            </div>
            <p className="checks__empty">Branch is asleep. Wake it to run checks and SQL.</p>
          </section>
        ) : machine.status === "failed" ? (
          <section className="checks panel" aria-label="Proof">
            <div className="checks__head">
              <span className="label">Proof</span>
            </div>
            <p className="checks__empty">No Postgres is running for this fork: {machine.error ?? "the fork failed"}.</p>
          </section>
        ) : (
          <section className="checks panel" aria-label="Proof">
            <div className="checks__head">
              <span className="label">Proof</span>
            </div>
            <p className="checks__empty">Waiting for Postgres to accept queries…</p>
          </section>
        )}
        <EventsPanel events={state.events} machineId={machine.id} />
      </div>

      {machine.status === "running" && !blocked && <SqlConsole machineId={machine.id} onRan={onRunChecks} toast={toast} />}
      {machine.status === "running" && blocked && (
        <p className="stage__note">Writer state is blocked — SQL is paused until reconcile verifies the stable writer port.</p>
      )}
      {asleep && <p className="stage__note">Branch is asleep. Wake it to run checks and SQL.</p>}
      {machine.status === "failed" && (
        <p className="stage__note">This fork failed{machine.error ? ` (${machine.error})` : ""}. Delete it and fork again from the writer.</p>
      )}

      {machine.endpoint && (
        <div className="dsn-line mono">
          <span className="label">Branch DSN</span>
          <code className="dsn-line__code">
            postgres://postgres:••••••@{machine.endpoint.host}:{machine.endpoint.port}/appdb
          </code>
          <span className="muted">own port, not the writer endpoint — Copy DSN fetches the full string on demand</span>
        </div>
      )}

      <ConfirmDialog
        open={dialog !== null}
        title={dialogTitle}
        body={dialogBody}
        confirmLabel={dialog === "promote" ? "Promote to writer" : dialog === "reset" ? "Reset branch" : "Delete branch"}
        tone={dialog === "delete" ? "danger" : "ink"}
        busy={working}
        onConfirm={() => void confirmDialog()}
        onCancel={() => setDialog(null)}
      />
    </>
  );
}
