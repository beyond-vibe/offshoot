import type { EventView } from "../../../shared/src/types.ts";

function time(iso: string): string {
  const d = new Date(iso);
  return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}:${String(d.getUTCSeconds()).padStart(2, "0")}`;
}

function detail(e: EventView): string {
  const d = (e.data ?? {}) as Record<string, unknown>;
  switch (e.kind) {
    case "fork.requested":
      return `from ${String(d.parentId ?? "writer")}`;
    case "fork.capture.done":
      return `${String(d.ms ?? "?")} ms · ${String(d.pointId ?? "")}`;
    case "fork.copy.done":
      return `${String(d.ms ?? "?")} ms`;
    case "fork.create.done":
      return `${String(d.ms ?? "?")} ms · ${String(d.machineId ?? "")}`;
    case "fork.ready": {
      const t = (d.timings ?? {}) as Record<string, unknown>;
      return `${String(t.totalMs ?? d.ms ?? "?")} ms total`;
    }
    case "fork.failed":
    case "branch.hibernate.failed":
    case "branch.wake.failed":
    case "promote.failed":
    case "branch.reset.failed":
    case "branch.delete.failed":
      return `${String(d.code ?? "error")}${d.message ? ` · ${String(d.message)}` : ""}`;
    case "sql.ran":
      return `${String(d.command ?? "SQL")} · ${String(d.rowCount ?? "?")} rows · ${String(d.durationMs ?? "?")} ms`;
    case "sql.failed":
      return `${String(d.code ?? "sql-error")} · ${String(d.durationMs ?? "?")} ms`;
    case "promote.started":
      return `previous writer ${String(d.previousWriterId ?? "")}`;
    case "machine.promoted":
      return `writer ${String(d.writerId ?? "")} · old writer port ${String(d.oldWriterPort ?? "")}`;
    case "branch.reset":
      return `from point ${String(d.originPointId ?? "")}`;
    case "reconcile.missing":
      return `machine ${String(d.machineId ?? "")} not found`;
    default:
      return typeof d.ms === "number" ? `${d.ms} ms` : "";
  }
}

export function EventsPanel({ events, machineId }: { events: EventView[]; machineId: string }) {
  const own = events.filter((e) => e.machineId === machineId).slice(-8);
  return (
    <section className="events panel" aria-label="Events">
      <div className="events__head">
        <span className="label">Events</span>
        <span className="label">{own.length}</span>
      </div>
      {own.length === 0 ? (
        <p className="events__empty muted">No events yet.</p>
      ) : (
        <ol className="events__list">
          {own.map((e) => (
            <li key={e.id} className="events__row mono">
              <span className="events__time">{time(e.at)}</span>
              <span className="events__kind">{e.kind}</span>
              <span className="events__detail">{detail(e)}</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
