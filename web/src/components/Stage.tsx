import type { ChecksResponse, MachineView, StateResponse } from "../../../shared/src/types.ts";
import { WriterStage } from "./WriterStage.tsx";
import { StateChip } from "./StateChip.tsx";
import { displayName } from "./Rail.tsx";

export interface StageProps {
  state: StateResponse;
  machine: MachineView;
  checks: ChecksResponse | null;
  checksLoading: boolean;
  checksError: string | null;
  onRunChecks: () => void;
  onFork: () => void;
  forkDisabledReason: string | null;
  onCopied: (ok: boolean, what?: string) => void;
  refresh: () => void;
  toast: (message: string, kind?: "info" | "fail") => void;
}

export function Stage(props: StageProps) {
  const { state, machine } = props;
  const isWriter = state.writerId === machine.id || machine.isWriter;
  if (isWriter) {
    return (
      <WriterStage
        state={state}
        machine={machine}
        checks={props.checks}
        checksLoading={props.checksLoading}
        checksError={props.checksError}
        onRunChecks={props.onRunChecks}
        onFork={props.onFork}
        forkDisabledReason={props.forkDisabledReason}
        onCopied={props.onCopied}
      />
    );
  }
  return (
    <>
      <div className="stage__eyebrow">
        <span className="label">Branch · {displayName(machine)}</span>
      </div>
      <div className="stage__title-row">
        <div className="stage__title-left">
          <h1 className="stage__title">{displayName(machine)}</h1>
          <StateChip status={machine.status} />
        </div>
      </div>
      <p className="muted">Branch controls are being wired.</p>
    </>
  );
}
