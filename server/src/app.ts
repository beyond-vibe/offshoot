import { existsSync } from "node:fs";
import { join } from "node:path";
import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance } from "fastify";
import { ZodError } from "zod";
import { ROOT, type Config } from "./config.ts";
import { BusyError, type Mutex } from "./mutex.ts";
import type { State } from "./state.ts";
import { OffshootError } from "./errors.ts";
import type { SqlOps } from "./services/checks.ts";
import type { VirtaxOps } from "./virtax/client.ts";
import { registerHealthRoutes } from "./routes/health.ts";
import { registerStateRoutes } from "./routes/state.ts";
import { registerBranchRoutes } from "./routes/branches.ts";
import { registerMachineRoutes } from "./routes/machines.ts";
import { registerEvidenceRoutes } from "./routes/evidence.ts";

export interface AppDeps {
  config: Config;
  state: State;
  ops: VirtaxOps | null;
  sql: SqlOps | null;
  mutex: Mutex;
  staticDir?: string | null;
}

export interface ReadyDeps extends AppDeps {
  ops: VirtaxOps;
  sql: SqlOps;
}

export function assertWriterNotBlocked(state: State): void {
  const reason = state.getSetting("writer_blocked");
  if (reason) throw new OffshootError("writer-blocked", `Writer state is blocked: ${reason}. Run reconcile.`, 409);
}

export function requireReady(deps: AppDeps): ReadyDeps {
  if (!deps.ops) throw new OffshootError("not-configured", "VIRTAX_API and VIRTAX_API_KEY are required to reach the virtax cluster", 503);
  if (!deps.sql) throw new OffshootError("not-configured", "Postgres endpoint is not configured; run pnpm setup:primary", 503);
  return deps as ReadyDeps;
}

export function buildApp(deps: AppDeps): FastifyInstance {
  const app = Fastify({ logger: process.env.VITEST ? false : { level: process.env.OFFSHOOT_LOG_LEVEL ?? "info" } });

  app.setErrorHandler((err: unknown, _req, reply) => {
    if (err instanceof OffshootError) {
      if (err.httpStatus >= 500) app.log.error({ code: err.code }, "request failed");
      return reply.status(err.httpStatus).send({ error: { code: err.code, message: err.message, detail: err.detail } });
    }
    if (err instanceof BusyError) {
      return reply.status(409).send({ error: { code: "busy", message: err.message } });
    }
    if (err instanceof ZodError) {
      return reply.status(400).send({ error: { code: "bad-request", message: err.issues[0]?.message ?? "invalid request", detail: err.issues } });
    }
    const e = err as { statusCode?: number; code?: string; message?: string };
    const status = typeof e.statusCode === "number" ? e.statusCode : 500;
    if (status >= 500) app.log.error({ code: e.code }, "request failed");
    return reply.status(status).send({
      error: {
        code: status >= 500 ? "internal" : (e.code ?? "bad-request"),
        message: status >= 500 ? "internal error" : (e.message ?? "bad request"),
      },
    });
  });

  registerHealthRoutes(app, deps);
  registerStateRoutes(app, deps);
  registerBranchRoutes(app, deps);
  registerMachineRoutes(app, deps);
  registerEvidenceRoutes(app, deps);

  const staticDir = deps.staticDir === undefined ? join(ROOT, "web/dist") : deps.staticDir;
  const hasStatic = !!staticDir && existsSync(join(staticDir, "index.html"));
  if (hasStatic && staticDir) {
    void app.register(fastifyStatic, { root: staticDir, prefix: "/", wildcard: true, index: ["index.html"] });
  }

  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith("/api/")) {
      return reply.status(404).send({ error: { code: "not-found", message: "no such endpoint" } });
    }
    if (hasStatic && staticDir && (req.method === "GET" || req.method === "HEAD")) {
      const path = req.url.split("?")[0] ?? "/";
      const looksLikeAsset = /\.[a-zA-Z0-9]+$/.test(path);
      if (!looksLikeAsset || existsSync(join(staticDir, path))) {
        return reply.type("text/html; charset=utf-8").sendFile("index.html");
      }
    }
    return reply.status(404).send({ error: { code: "not-found", message: "not found" } });
  });

  return app;
}
