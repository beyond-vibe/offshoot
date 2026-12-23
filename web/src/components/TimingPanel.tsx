import { useEffect, useState } from "react";
import type { EventView, MachineView } from "../../../shared/src/types.ts";
import { StepList, type TimingStep } from "./StepList.tsx";
import { CopyButton } from "./FactRow.tsx";

function clock(iso: string | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}:${String(d.getUTCSeconds()).padStart(2, "0")}`;
}

const PENDING_STEPS: TimingStep[] = [
  { key: "capture", label: "capture", ms: 0, note: "point + frozen disks" },
  { key: "copy", label: "copy", ms: 0, note: "COW copies ×2" },
  { key: "start", label: "start", ms: 0, note: "machine running" },
  { key: "ready", label: "ready", ms: 0, note: "first SELECT 1" },
];

function eventSummary(e: EventView | undefined): string {
  if (!e) return "requesting fork…";
  const d = (e.data ?? {}) as Record<string, unknown>;
  if (typeof d.ms === "number") return `${e.kind} · ${d.ms} ms`;
  if (e.kind === "fork.requested") return `forking from ${String(d.parentId ?? "writer")}`;
  return e.kind;
}

export function TimingPanel(props: {
  machine: MachineView;
  events: EventView[];
  onCopied: (ok: boolean, what?: string) => void;
}) {
  const { machine, events, onCopied } = props;
  const [now, setNow] = useState(() => Date.now());
  const active = machine.status === "creating" || machine.status === "promoting" || machine.status === "deleting";

  useEffect(() => {
    if (!active) return;
    const t = window.setInterval(() => setNow(Date.now()), 100);
    return () => window.clearInterval(t);
  }, [active]);

  const latest = events[events.length - 1];

  if (active) {
    const elapsed = Math.max(0, now - Date.parse(machine.createdAt));
    return (
      <section className="timing timing--creating" aria-label="Fork progress" aria-live="polite">
        <div className="timing__left">
          <span className="label label--stage">{machine.status === "creating" ? "Forking…" : `${machine.status}…`}</span>
          <span className="timing__big mono">{(elapsed / 1000).toFixed(1)} s</span>
          <span className="timing__sub mono">{eventSummary(latest)}</span>
        </div>
        <div className="timing__right">
          <span className="label label--stage">Steps</span>
          <StepList steps={PENDING_STEPS} pending />
        </div>
      </section>
    );
  }

  if (machine.status === "failed") {
    return (
      <section className="timing timing--failed" role="alert" aria-label="Fork failed">
        <div className="timing__left">
          <span className="label">Fork failed</span>
          <span className="timing__big timing__big--fail">Not ready</span>
          <span className="timing__sub mono">{machine.error ?? "The fork did not complete."}</span>
        </div>
        <div className="timing__right">
          <span className="label">What to do</span>
          <p className="timing__note">
            Resources created for this fork were cleaned up. Delete this entry, or start a new fork from the writer.
          </p>
        </div>
      </section>
    );
  }

  const t = machine.timings ?? {};
  const steps: TimingStep[] = [
    { key: "capture", label: "capture", ms: t.captureMs ?? 0, note: "point + frozen disks" },
    { key: "copy", label: "copy", ms: t.copyMs ?? 0, note: "COW copies ×2" },
    { key: "start", label: "start", ms: t.createMs ?? 0, note: "machine running" },
    { key: "ready", label: "ready", ms: t.readyMs ?? 0, note: "first SELECT 1" },
  ];
  const total = t.totalMs ?? steps.reduce((s, x) => s + x.ms, 0);

  const facts: Array<{ label: string; value: string; copy?: string }> = [
    ...(machine.machineId ? [{ label: "machine", value: machine.machineId, copy: machine.machineId }] : []),
    ...(machine.originPointId ? [{ label: "point", value: machine.originPointId, copy: machine.originPointId }] : []),
    ...(machine.bootDiskId ? [{ label: "boot", value: machine.bootDiskId, copy: machine.bootDiskId }] : []),
    ...(machine.dataDiskId ? [{ label: "data", value: machine.dataDiskId, copy: machine.dataDiskId }] : []),
    ...(machine.port ? [{ label: "port", value: `${machine.address ?? "—"}:${machine.port}` }] : []),
    ...(machine.networkId ? [{ label: "net", value: machine.networkId, copy: machine.networkId }] : []),
  ];

  return (
    <section className="timing" aria-label="Fork timing">
      <div className="timing__left">
        <span className="label label--stage">To a running Postgres</span>
        <span className="timing__big mono">{(total / 1000).toFixed(2)} s</span>
        <span className="timing__sub mono">
          captured {clock(machine.createdAt)} UTC · {machine.machineId ?? "—"}
        </span>
      </div>
      <div className="timing__right">
        <span className="label label--stage">Steps</span>
        <StepList steps={steps} />
      </div>
      <div className="timing__facts">
        {facts.map((f) => (
          <span key={f.label} className="timing__fact mono">
            <span className="timing__fact-label">{f.label}</span> {f.value}
            {f.copy && <CopyButton text={f.copy} label={`Copy ${f.label} id`} onCopied={(ok) => onCopied(ok, `${f.label} id copied`)} stage />}
          </span>
        ))}
      </div>
    </section>
  );
}
