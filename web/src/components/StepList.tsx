export interface TimingStep {
  key: string;
  label: string;
  ms: number;
  note: string;
}

export function StepList({ steps, pending = false }: { steps: TimingStep[]; pending?: boolean }) {
  if (pending) {
    return (
      <ol className="steps steps--pending">
        {steps.map((s, i) => (
          <li key={s.key} className="steps__row">
            <span className="steps__idx mono">{String(i + 1).padStart(2, "0")}</span>
            <span className="steps__label mono">{s.label}</span>
            <span className="steps__note">{s.note}</span>
          </li>
        ))}
      </ol>
    );
  }
  const total = steps.reduce((sum, s) => sum + Math.max(0, s.ms), 0) || 1;
  return (
    <div className="steps">
      <div className="steps__bar" aria-hidden="true">
        {steps.map((s, i) => (
          <span
            key={s.key}
            className={`steps__seg${i === steps.length - 1 ? " steps__seg--last" : ""}`}
            style={{ flexGrow: Math.max(1, s.ms) }}
          />
        ))}
      </div>
      <ol className="steps__list">
        {steps.map((s, i) => (
          <li key={s.key} className="steps__row">
            <span className="steps__idx mono">{String(i + 1).padStart(2, "0")}</span>
            <span className="steps__label mono">{s.label}</span>
            <span className="steps__ms mono">{(s.ms / 1000).toFixed(2)} s</span>
            <span className="steps__note">{s.note}</span>
            <span className="steps__pct mono">{Math.round((Math.max(0, s.ms) / total) * 100)}%</span>
          </li>
        ))}
      </ol>
    </div>
  );
}
