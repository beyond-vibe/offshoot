import type { ChecksResponse, MachineView, StateResponse } from "../../../shared/src/types.ts";
import { WriterStage } from "./WriterStage.tsx";
import { BranchStage } from "./BranchStage.tsx";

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
  onCopyDsn: () => void;
  refresh: () => void;
  toast: (message: string, kind?: "info" | "fail") => void;
  onDeleted: () => void;
  onSelect: (id: string) => void;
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
        onCopyDsn={props.onCopyDsn}
      />
    );
  }
  return (
    <BranchStage
      state={state}
      machine={machine}
      checks={props.checks}
      checksLoading={props.checksLoading}
      checksError={props.checksError}
      onRunChecks={props.onRunChecks}
      onCopied={props.onCopied}
      onCopyDsn={props.onCopyDsn}
      refresh={props.refresh}
      toast={props.toast}
      onDeleted={props.onDeleted}
      onSelect={props.onSelect}
    />
  );
}
