import type {
  ChecksResponse,
  DsnResponse,
  EvidenceFile,
  MachineView,
  StateResponse,
  SqlResponse,
} from "../../shared/src/types.ts";

export class ApiRequestError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
    readonly detail?: unknown,
  ) {
    super(message);
    this.name = "ApiRequestError";
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      cache: "no-store",
      ...init,
      headers: { ...(init?.body ? { "content-type": "application/json" } : {}), ...(init?.headers ?? {}) },
    });
  } catch {
    throw new ApiRequestError("network", "Could not reach the controller — retry.", 0);
  }
  if (res.status === 204) return undefined as T;
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  if (!res.ok) {
    const err = (body as { error?: { code?: string; message?: string; detail?: unknown } } | null)?.error;
    throw new ApiRequestError(err?.code ?? "request-failed", err?.message ?? `Request failed (${res.status})`, res.status, err?.detail);
  }
  return body as T;
}

/** Request-specific message for a failed checks request (never the controller-down banner text). */
export function checkErrorMessage(e: unknown): string {
  if (e instanceof ApiRequestError) {
    if (e.code === "network") return "Could not load checks — controller unreachable. Retry.";
    return `Could not load checks — ${e.message}`;
  }
  const detail = (e as Error)?.message ?? "request failed";
  return `Could not load checks — ${detail}. Retry.`;
}

export interface PromoteResponse {
  machine: MachineView;
  writerId: string;
  previousWriter: MachineView;
}

export const api = {
  state: () => request<StateResponse>("/api/state"),
  fork: (parentId?: string, label?: string) =>
    request<{ id: string }>("/api/branches", { method: "POST", body: JSON.stringify({ ...(parentId ? { parentId } : {}), ...(label ? { label } : {}) }) }),
  checks: (id: string) => request<ChecksResponse>(`/api/machines/${encodeURIComponent(id)}/checks`),
  dsn: (id: string) => request<DsnResponse>(`/api/machines/${encodeURIComponent(id)}/dsn`),
  sql: (id: string, sql: string) =>
    request<SqlResponse>(`/api/machines/${encodeURIComponent(id)}/sql`, { method: "POST", body: JSON.stringify({ sql }) }),
  hibernate: (id: string) => request<MachineView>(`/api/machines/${encodeURIComponent(id)}/hibernate`, { method: "POST" }),
  wake: (id: string) => request<MachineView>(`/api/machines/${encodeURIComponent(id)}/wake`, { method: "POST" }),
  promote: (id: string) => request<PromoteResponse>(`/api/machines/${encodeURIComponent(id)}/promote`, { method: "POST" }),
  reset: (id: string) => request<{ id: string }>(`/api/machines/${encodeURIComponent(id)}/reset`, { method: "POST" }),
  remove: (id: string) => request<void>(`/api/machines/${encodeURIComponent(id)}`, { method: "DELETE" }),
  reconcile: () =>
    request<{ checked: number; markedFailed: number; writerOk?: boolean; writerBlocked?: string; released?: number; pendingReleases?: number }>(
      "/api/reconcile",
      { method: "POST" },
    ),
  evidenceLatest: () => request<EvidenceFile>("/api/evidence/latest"),
  evidenceRun: (runId: string) => request<EvidenceFile>(`/api/evidence/${encodeURIComponent(runId)}`),
};
