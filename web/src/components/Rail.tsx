import type { MachineView } from "../../../shared/src/types.ts";

function ago(iso: string): string {
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}

export function displayName(m: Pick<MachineView, "id" | "kind">): string {
  return m.id === "primary" ? "primary" : m.id;
}

export function Rail(props: {
  machines: MachineView[];
  writerId: string | null;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onFork: () => void;
  forkLabel: string;
  forkDisabledReason: string | null;
  forkBusy: boolean;
}) {
  const { machines, writerId, selectedId, onSelect, onFork, forkLabel, forkDisabledReason, forkBusy } = props;
  const byParent = new Map<string, MachineView[]>();
  const ids = new Set(machines.map((m) => m.id));
  for (const m of machines) {
    const key = m.parentId && ids.has(m.parentId) ? m.parentId : "__root";
    const list = byParent.get(key) ?? [];
    list.push(m);
    byParent.set(key, list);
  }
  const roots = byParent.get("__root") ?? [];
  const branches = machines.filter((m) => m.kind === "branch").length;
  const forked = machines
    .filter((m) => m.kind === "branch" && typeof m.timings?.totalMs === "number")
    .sort((a, b) => (b.readyAt ?? b.createdAt).localeCompare(a.readyAt ?? a.createdAt))[0];
  const caption = forkDisabledReason ?? (forked ? `last fork ${((forked.timings?.totalMs ?? 0) / 1000).toFixed(2)} s · measured` : "point + COW · no dump");

  const renderNode = (m: MachineView, depth: number): React.ReactNode => {
    const children = byParent.get(m.id) ?? [];
    const selected = selectedId === m.id;
    const parent = m.parentId ? machines.find((x) => x.id === m.parentId) : undefined;
    const isWriter = writerId === m.id || m.isWriter;
    return (
      <li key={m.id} className="rail__item">
        <button
          type="button"
          className={`rail__node${selected ? " rail__node--selected" : ""}`}
          data-depth={depth}
          onClick={() => onSelect(m.id)}
          aria-current={selected ? "true" : undefined}
        >
          {depth > 0 && <span className="rail__tick" aria-hidden="true" />}
          <span className={`rail__dot rail__dot--${m.status}${m.status === "creating" ? " pulse" : ""}`} aria-hidden="true" />
          <span className="rail__text">
            <span className="rail__name mono">{m.id === "primary" ? "primary" : m.id}</span>
            <span className="rail__sub mono">
              {m.label ? `${m.label} · ` : ""}
              {m.status} · {ago(m.createdAt)}
              {parent ? ` · from ${displayName(parent)}` : isWriter ? "" : ""}
            </span>
          </span>
          {isWriter && <span className="rail__writer mono">WRITER</span>}
        </button>
        {children.length > 0 && <ul className="rail__children">{children.map((c) => renderNode(c, depth + 1))}</ul>}
      </li>
    );
  };

  const sortedRoots = [...roots].sort((a, b) => (a.kind === b.kind ? a.createdAt.localeCompare(b.createdAt) : a.kind === "primary" ? -1 : 1));

  return (
    <aside className="rail" aria-label="Database lineage">
      <div className="rail__head">
        <span className="label">Lineage</span>
        <span className="label rail__count">
          1 writer · {branches} branch{branches === 1 ? "" : "es"}
        </span>
      </div>
      <div className="rail__tree-wrap">
        {sortedRoots.length === 0 ? (
          <p className="rail__empty muted">No machines yet.</p>
        ) : (
          <ul className="rail__tree">{sortedRoots.map((m) => renderNode(m, 0))}</ul>
        )}
      </div>
      <div className="rail__cta">
        <button type="button" className="btn btn--primary btn--lg rail__fork" onClick={onFork} disabled={!!forkDisabledReason || forkBusy}>
          {forkBusy ? "Forking…" : forkLabel}
        </button>
        <span className={`rail__caption mono${forkDisabledReason ? " rail__caption--reason" : ""}`}>{caption}</span>
      </div>
    </aside>
  );
}
