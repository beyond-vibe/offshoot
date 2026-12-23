import { Link } from "../router.tsx";

export function NotFoundPage() {
  return (
    <main className="not-found">
      <span className="label">404</span>
      <h1>Nothing on this branch.</h1>
      <p>
        <Link to="/">Back to the workspace</Link>
      </p>
    </main>
  );
}
