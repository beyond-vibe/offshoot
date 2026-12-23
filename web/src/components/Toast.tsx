import { useEffect } from "react";

export interface ToastState {
  id: number;
  message: string;
  kind?: "info" | "fail";
}

export function Toast({ toast, onDone }: { toast: ToastState | null; onDone: () => void }) {
  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(onDone, 4000);
    return () => window.clearTimeout(t);
  }, [toast, onDone]);

  if (!toast) return null;
  return (
    <div className={`toast${toast.kind === "fail" ? " toast--fail" : ""}`} role="status" aria-live="polite" key={toast.id}>
      {toast.message}
    </div>
  );
}
