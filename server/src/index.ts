import { execFileSync } from "node:child_process";
import Fastify from "fastify";
import { loadConfig, loadDotEnv, ROOT } from "./config.ts";
import { openDb } from "./db.ts";
import { State } from "./state.ts";

export function gitCommit(): string {
  if (process.env.OFFSHOOT_COMMIT) return process.env.OFFSHOOT_COMMIT;
  try {
    return execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: ROOT, encoding: "utf8" }).trim();
  } catch {
    return "unknown";
  }
}

async function main(): Promise<void> {
  loadDotEnv();
  const config = loadConfig();
  const db = openDb(config.dbPath);
  const state = new State(db);
  const app = Fastify({ logger: { level: process.env.OFFSHOOT_LOG_LEVEL ?? "info" } });

  app.get("/api/health", async () => ({
    ok: true,
    version: "0.1.0",
    commit: gitCommit(),
    virtaxConfigured: config.virtaxConfigured,
    cluster: config.virtaxApi ? config.virtaxApi.replace(/\d+\.\d+\.\d+\.\d+/, "<host>") : null,
  }));

  app.setErrorHandler((err: unknown, _req, reply) => {
    const e = err as { statusCode?: number; code?: string; message?: string };
    const status = typeof e.statusCode === "number" ? e.statusCode : 500;
    if (status >= 500) app.log.error({ code: e.code }, "request failed");
    void reply.status(status).send({
      error: {
        code: e.code ?? "internal",
        message: status >= 500 ? "internal error" : (e.message ?? "bad request"),
      },
    });
  });

  const close = async () => {
    try {
      await app.close();
    } finally {
      state.close();
    }
  };
  process.once("SIGINT", () => void close().then(() => process.exit(0)));
  process.once("SIGTERM", () => void close().then(() => process.exit(0)));

  await app.listen({ host: config.host, port: config.port });
  app.log.info({ host: config.host, port: config.port, dataDir: config.dataDir }, "offshoot controller listening");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error(`offshoot: ${(e as Error).message}`);
    process.exit(1);
  });
}
