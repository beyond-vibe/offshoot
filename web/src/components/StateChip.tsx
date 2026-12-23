import type { MachineStatus } from "../../../shared/src/types.ts";

const LABELS: Record<MachineStatus, string> = {
  creating: "Creating",
  running: "Running",
  hibernated: "Hibernated",
  promoting: "Promoting",
  failed: "Failed",
  deleting: "Deleting",
};

const CLASSES: Record<MachineStatus, string> = {
  creating: "chip--branch",
  running: "chip--verify",
  hibernated: "chip--sleep",
  promoting: "chip--warn",
  failed: "chip--fail",
  deleting: "chip--muted",
};

export function StateChip({ status }: { status: MachineStatus }) {
  return (
    <span className={`chip ${CLASSES[status]}`}>
      <span className={`chip__dot${status === "creating" ? " pulse" : ""}`} aria-hidden="true" />
      {LABELS[status]}
    </span>
  );
}
