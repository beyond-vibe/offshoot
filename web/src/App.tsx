import { useCallback, useEffect, useRef, useState } from "react";
import type { StateResponse } from "../../shared/src/types.ts";
import { api } from "./api.ts";
import { usePath } from "./router.tsx";
import { Header } from "./components/Header.tsx";
import { WorkspacePage } from "./pages/WorkspacePage.tsx";
import { EvidencePage } from "./pages/EvidencePage.tsx";
import { NotFoundPage } from "./pages/NotFoundPage.tsx";

export interface PageProps {
  state: StateResponse | null;
  error: string | null;
  refresh: () => void;
}

export function App() {
  const path = usePath();
  const [state, setState] = useState<StateResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => {
    let cancelled = false;
    let delay = 0;
    const tick = async () => {
      try {
        const next = await api.state();
        if (cancelled) return;
        setState(next);
        setError(null);
        delay = next.busy || next.machines.some((m) => m.status === "creating" || m.status === "promoting" || m.status === "deleting") ? 500 : 2500;
      } catch (e) {
        if (cancelled) return;
        setError((e as Error).message);
        delay = 2000;
      }
      if (!cancelled) timer.current = window.setTimeout(tick, delay);
    };
    void tick();
    return () => {
      cancelled = true;
      if (timer.current) window.clearTimeout(timer.current);
    };
  }, [nonce]);

  const refresh = useCallback(() => setNonce((n) => n + 1), []);

  return (
    <>
      <Header state={state} error={error} path={path} refresh={refresh} />
      {path === "/" ? (
        <WorkspacePage state={state} error={error} refresh={refresh} />
      ) : path === "/evidence" ? (
        <EvidencePage state={state} error={error} refresh={refresh} />
      ) : (
        <NotFoundPage />
      )}
    </>
  );
}
