import { loadConfig, loadDotEnv, readSecrets } from "./config.ts";
import { openDb } from "./db.ts";
import { State } from "./state.ts";
import { Mutex } from "./mutex.ts";
import { buildApp } from "./app.ts";
import { connectVirtax, createVirtaxOps, type VirtaxOps } from "./virtax/client.ts";
import { createPgOps } from "./services/checks.ts";
import { reconcile } from "./virtax/branches.ts";

async function main(): Promise<void> {
  loadDotEnv();
  const config = loadConfig();
  const db = openDb(config.dbPath);
  const state = new State(db);
  const mutex = new Mutex();

  let ops: VirtaxOps | null = null;
  if (config.virtaxConfigured) {
    try {
      const client = await connectVirtax({ endpoint: config.virtaxApi, apiKey: config.virtaxApiKey });
      ops = createVirtaxOps(client);
    } catch (e) {
      console.error(`offshoot: virtax cluster unreachable at startup: ${(e as Error).message}`);
      ops = null;
    }
  }

  const password = readSecrets(config).pgPassword;
  const sql = config.publicHost && password ? createPgOps({ host: config.publicHost, user: config.pgUser, password, database: config.pgDb }) : null;

  if (ops) {
    try {
      const res = await reconcile({ ops, state });
      console.error(`offshoot: reconcile checked ${res.checked} machine(s), marked ${res.markedFailed} failed`);
    } catch (e) {
      console.error(`offshoot: reconcile at startup failed: ${(e as Error).message}`);
    }
  }

  const loopback = config.host === "127.0.0.1" || config.host === "localhost" || config.host === "::1";
  if (!loopback) {
    console.error(
      `offshoot: WARNING: binding ${config.host} because OFFSHOOT_ALLOW_REMOTE=1 — the controller API has NO authentication and exposes operator DSNs; do not expose it to an untrusted network`,
    );
  }

  const app = buildApp({ config, state, ops, sql, mutex });

  const close = async () => {
    try {
      await app.close();
    } finally {
      if (ops) await ops.close();
      if (sql) await sql.close?.().catch(() => {});
      state.close();
    }
  };
  process.once("SIGINT", () => void close().then(() => process.exit(0)));
  process.once("SIGTERM", () => void close().then(() => process.exit(0)));

  await app.listen({ host: config.host, port: config.port });
  app.log.info({ host: config.host, port: config.port, dataDir: config.dataDir, virtax: !!ops, postgres: !!sql }, "offshoot controller listening");
}

main().catch((e) => {
  console.error(`offshoot: ${(e as Error).message}`);
  process.exit(1);
});
