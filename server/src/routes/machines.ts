import type { FastifyInstance } from "fastify";
import { assertWriterNotBlocked, requireReady, type AppDeps, type ReadyDeps } from "../app.ts";
import { OffshootError } from "../errors.ts";
import { BusyError } from "../mutex.ts";
import { parseWith } from "../http.ts";
import { readSecrets } from "../config.ts";
import { machineIdParam, sqlRequest } from "../../../shared/src/schemas.ts";
import {
  assertResettable,
  deleteBranch,
  hibernateBranch,
  promoteBranch,
  resetBranch,
  runChecks,
  wakeBranch,
} from "../virtax/branches.ts";

const FORBIDDEN_SQL = /^\s*(begin|commit|rollback|savepoint|release|start\s+transaction|alter\s+system|copy|create\s+database|drop\s+database)\b/i;

function normalizeSql(sql: string): string {
  const trimmed = sql.trim().replace(/;+\s*$/, "").trim();
  if (!trimmed) throw new OffshootError("bad-request", "SQL is empty", 400);
  if (trimmed.includes(";")) throw new OffshootError("multi-statement", "Run one SQL statement at a time.", 400);
  if (FORBIDDEN_SQL.test(trimmed)) throw new OffshootError("forbidden-sql", "Transaction control, COPY and ALTER SYSTEM are not allowed in the console.", 400);
  return trimmed;
}

function writerId(state: AppDeps["state"]): string | undefined {
  return state.getSetting("writer_machine_id") ?? state.getWriter()?.id;
}

function forkDeps(ready: ReadyDeps) {
  return { ops: ready.ops, state: ready.state, config: ready.config, sql: ready.sql };
}

function buildDsn(config: AppDeps["config"], password: string, host: string, port: number): string {
  return `postgres://${encodeURIComponent(config.pgUser)}:${encodeURIComponent(password)}@${host}:${port}/${encodeURIComponent(config.pgDb)}`;
}

export function registerMachineRoutes(app: FastifyInstance, deps: AppDeps): void {
  app.get("/api/machines/:id/dsn", async (request) => {
    const ready = requireReady(deps);
    const { id } = parseWith(machineIdParam, request.params);
    const { state, config } = ready;
    const m = state.getMachine(id);
    if (!m) throw new OffshootError("no-such-machine", `no machine ${id}`, 404);

    const blocked = state.getSetting("writer_blocked");
    if (blocked) throw new OffshootError("writer-blocked", `Writer state is blocked: ${blocked}. Run reconcile.`, 409);
    const currentWriterId = writerId(state);
    const isWriterRow = m.isWriter;
    const isWriterId = currentWriterId === m.id;
    if (isWriterRow !== isWriterId) {
      throw new OffshootError("writer-blocked", "Writer state is ambiguous; run reconcile before copying a DSN.", 409);
    }
    const password = readSecrets(config).pgPassword;
    if (!config.publicHost || !password) throw new OffshootError("not-configured", "Postgres endpoint is not configured; run pnpm setup:primary", 503);

    if (isWriterRow) {
      const writerPort = Number(state.getSetting("writer_port"));
      const writerPortId = state.getSetting("writer_port_id");
      if (!writerPortId || !Number.isFinite(writerPort) || writerPort <= 0) {
        throw new OffshootError("writer-blocked", "Writer state is ambiguous: the stable writer port is not recorded; run reconcile.", 409);
      }
      if (m.status !== "running") throw new OffshootError("not-running", `the writer ${m.name} is ${m.status}`, 409);
      return {
        dsn: buildDsn(config, password, config.publicHost, writerPort),
        endpoint: "writer" as const,
        host: config.publicHost,
        port: writerPort,
      };
    }

    if (!m.port) throw new OffshootError("no-port", `${m.name} has no public port yet`, 409);
    return {
      dsn: buildDsn(config, password, config.publicHost, m.port),
      endpoint: "own" as const,
      host: config.publicHost,
      port: m.port,
    };
  });

  app.get("/api/machines/:id/checks", async (request) => {
    const ready = requireReady(deps);
    const { id } = parseWith(machineIdParam, request.params);
    return runChecks(forkDeps(ready), id);
  });

  app.post("/api/machines/:id/sql", async (request) => {
    const ready = requireReady(deps);
    const { id } = parseWith(machineIdParam, request.params);
    const body = parseWith(sqlRequest, request.body ?? {});
    const state = ready.state;
    assertWriterNotBlocked(state);
    const m = state.getMachine(id);
    if (!m) throw new OffshootError("no-such-machine", `no machine ${id}`, 404);
    if (m.isWriter || writerId(state) === id) {
      throw new OffshootError("read-only-primary", "SQL runs on branches only. The writer stays read-only here.", 403);
    }
    if (m.status !== "running" || !m.port) {
      throw new OffshootError("not-running", `${m.name} is ${m.status}; wake it before running SQL.`, 409);
    }
    const text = normalizeSql(body.sql);
    const started = performance.now();
    let res;
    try {
      res = await deps.mutex.run(() => ready.sql.run(m.port!, text, 10_000));
      const durationMs = Math.round(performance.now() - started);
      state.addSqlRun({ machineId: id, sql: text, durationMs, rowCount: res.rowCount, ok: true });
      state.addEvent({ machineId: id, kind: "sql.ran", data: { durationMs, rowCount: res.rowCount, command: res.command } });
      return {
        command: res.command,
        columns: res.columns,
        rows: res.rows.slice(0, 200),
        rowCount: res.rowCount,
        durationMs,
      };
    } catch (e) {
      if (e instanceof BusyError) throw e;
      const durationMs = Math.round(performance.now() - started);
      const message = (e as Error).message || "SQL failed";
      state.addSqlRun({ machineId: id, sql: text, durationMs, rowCount: null, ok: false, error: message.slice(0, 500) });
      state.addEvent({ machineId: id, kind: "sql.failed", data: { durationMs, code: (e as { code?: string }).code } });
      throw new OffshootError("sql-error", message, 400);
    }
  });

  app.post("/api/machines/:id/hibernate", async (request) => {
    const ready = requireReady(deps);
    const { id } = parseWith(machineIdParam, request.params);
    assertWriterNotBlocked(ready.state);
    return deps.mutex.run(() => hibernateBranch(forkDeps(ready), id));
  });

  app.post("/api/machines/:id/wake", async (request) => {
    const ready = requireReady(deps);
    const { id } = parseWith(machineIdParam, request.params);
    assertWriterNotBlocked(ready.state);
    return deps.mutex.run(() => wakeBranch(forkDeps(ready), id));
  });

  app.post("/api/machines/:id/promote", async (request) => {
    const ready = requireReady(deps);
    const { id } = parseWith(machineIdParam, request.params);
    assertWriterNotBlocked(ready.state);
    return deps.mutex.run(() => promoteBranch(forkDeps(ready), id));
  });

  app.post("/api/machines/:id/reset", async (request, reply) => {
    const ready = requireReady(deps);
    const { id } = parseWith(machineIdParam, request.params);
    assertWriterNotBlocked(ready.state);
    if (deps.mutex.isBusy()) throw new OffshootError("busy", "a branch operation is already running", 409);
    assertResettable(ready.state, id);
    void deps.mutex
      .run(() => resetBranch(forkDeps(ready), id))
      .catch((e: unknown) => {
        app.log.warn({ code: (e as { code?: string }).code ?? "reset-failed" }, "background reset failed");
      });
    return reply.status(202).send({ id });
  });

  app.delete("/api/machines/:id", async (request, reply) => {
    const ready = requireReady(deps);
    const { id } = parseWith(machineIdParam, request.params);
    assertWriterNotBlocked(ready.state);
    await deps.mutex.run(() => deleteBranch(forkDeps(ready), id));
    return reply.status(204).send();
  });
}
