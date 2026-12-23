import type { FastifyInstance } from "fastify";
import type { AppDeps } from "../app.ts";
import { gitCommit } from "../config.ts";

export function registerHealthRoutes(app: FastifyInstance, deps: AppDeps): void {
  app.get("/api/health", async () => ({
    ok: true,
    version: "0.1.0",
    commit: gitCommit(),
    virtaxConfigured: deps.config.virtaxConfigured,
    postgresConfigured: !!deps.sql,
  }));
}
