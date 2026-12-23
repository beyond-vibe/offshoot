import type { StateResponse } from "../../../shared/src/types.ts";
import { Link } from "../router.tsx";

export function BrandMark({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" className="brand-mark">
      <rect x="0" y="0" width="24" height="24" rx="2.5" fill="#141A17" />
      <path d="M8 18.5 V6.2" stroke="#F1ECDF" strokeWidth="2.3" strokeLinecap="round" />
      <path d="M8 13.2 L14.6 7.4" stroke="#F1ECDF" strokeWidth="2.3" strokeLinecap="round" />
      <circle cx="16.6" cy="5.8" r="2.5" fill="#C4402A" />
    </svg>
  );
}

export function Header(props: { state: StateResponse | null; error: string | null; path: string; refresh: () => void }) {
  const { state, error, path, refresh } = props;
  const branches = state ? state.machines.filter((m) => m.kind === "branch").length : 0;
  const cluster = state?.cluster;

  let banner: string | null = null;
  if (error) {
    banner = "Controller unreachable — start it with pnpm start.";
  } else if (state && !state.cluster.reachable) {
    banner = state.cluster.error === "not-configured"
      ? "Cluster unreachable — set VIRTAX_API and VIRTAX_API_KEY in .env, then restart the controller."
      : `Cluster unreachable — check VIRTAX_API and VIRTAX_API_KEY. ${state.cluster.error ?? ""}`.trim();
  }

  return (
    <header className="header">
      <div className="header__row">
        <Link to="/" className="wordmark" aria-label="Offshoot — workspace">
          <BrandMark />
          <span>Offshoot</span>
        </Link>

        <div className="header__cluster mono" aria-label="Cluster status">
          {state?.cluster.reachable ? (
            <>
              <span>virtax {cluster?.build?.slice(0, 12) ?? "—"}</span>
              <span className="header__sep">·</span>
              <span>{cluster?.nodes ?? "—"} nodes</span>
              <span className="header__sep">·</span>
              <span>{cluster?.workers ?? "—"} worker{cluster?.workers === 1 ? "" : "s"}</span>
              <span className="header__sep">·</span>
              <span>{branches} branch{branches === 1 ? "" : "es"}</span>
            </>
          ) : (
            <span>cluster {state ? "unreachable" : "…"}</span>
          )}
          {state?.busy && (
            <>
              <span className="header__sep">·</span>
              <span className="header__busy">BUSY</span>
            </>
          )}
        </div>

        <nav className="header__nav" aria-label="Primary">
          <Link to="/" className={`header__link${path === "/" ? " header__link--active" : ""}`} aria-current={path === "/" ? "page" : undefined}>
            Workspace
          </Link>
          <Link
            to="/evidence"
            className={`header__link${path === "/evidence" ? " header__link--active" : ""}`}
            aria-current={path === "/evidence" ? "page" : undefined}
          >
            Evidence
          </Link>
        </nav>
      </div>
      {banner && (
        <div className="banner" role="status">
          <span>{banner}</span>
          <button type="button" onClick={refresh}>
            Retry
          </button>
        </div>
      )}
    </header>
  );
}
