import { copyText } from "../clipboard.ts";

export function CopyIcon() {
  return (
    <svg className="icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="5.5" y="5.5" width="8" height="8" rx="1" />
      <path d="M10.5 5.5V4a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 4v5A1.5 1.5 0 0 0 4 10.5h1.5" />
    </svg>
  );
}

export function CopyButton(props: { text: string; label: string; onCopied?: (ok: boolean) => void; className?: string; stage?: boolean }) {
  const { text, label, onCopied, className = "", stage = false } = props;
  return (
    <button
      type="button"
      className={`icon-btn${stage ? " icon-btn--stage" : ""} ${className}`.trim()}
      aria-label={label}
      title={label}
      onClick={async () => {
        const ok = await copyText(text);
        onCopied?.(ok);
      }}
    >
      <CopyIcon />
    </button>
  );
}

export function FactRow(props: { label: string; value: string; mono?: boolean; copyValue?: string; onCopied?: (ok: boolean) => void; className?: string; stage?: boolean }) {
  const { label, value, mono = true, copyValue, onCopied, className = "", stage = false } = props;
  return (
    <div className={`fact ${className}`.trim()}>
      <span className={`label${stage ? " label--stage" : ""}`}>{label}</span>
      <span className={`fact__value${mono ? " mono" : ""}`}>{value}</span>
      {copyValue !== undefined && <CopyButton text={copyValue} label={`Copy ${label.toLowerCase()}`} onCopied={onCopied} stage={stage} />}
    </div>
  );
}
