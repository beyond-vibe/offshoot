import type { PageProps } from "../App.tsx";

export function EvidencePage({ state }: PageProps) {
  return (
    <main className="evidence">
      <span className="label">EVIDENCE</span>
      <h1>Evidence</h1>
      <p>{state?.evidence ? `Latest run ${state.evidence.runId}` : "No evidence yet."}</p>
    </main>
  );
}
