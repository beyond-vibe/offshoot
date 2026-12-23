import { join } from "node:path";
import { loadConfig, loadDotEnv, readSecrets } from "../config.ts";
import { openDb } from "../db.ts";
import { State } from "../state.ts";
import { startLoad } from "../services/load.ts";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main(): Promise<void> {
  loadDotEnv();
  const config = loadConfig();
  if (!config.publicHost) throw new Error("OFFSHOOT_PUBLIC_HOST is not set (.env)");
  const db = openDb(config.dbPath);
  const state = new State(db);
  const writer = state.getWriter();
  const port = Number(state.getSetting("writer_port") ?? writer?.port);
  if (!port) throw new Error("no writer port recorded; run pnpm setup:primary first");
  const password = readSecrets(config).pgPassword;
  if (!password) throw new Error("no Postgres password in .offshoot/secrets.json; run pnpm setup:primary first");
  state.close();

  const seconds = arg("seconds") !== undefined ? Number(arg("seconds")) : undefined;
  if (seconds !== undefined && (!Number.isFinite(seconds) || seconds <= 0)) throw new Error("--seconds must be a positive number");
  const concurrency = arg("concurrency") !== undefined ? Number(arg("concurrency")) : 8;
  if (!Number.isFinite(concurrency) || concurrency < 1 || concurrency > 64) throw new Error("--concurrency must be between 1 and 64");

  const statsPath = join(config.dataDir, "load-stats.json");
  const handle = startLoad({
    host: config.publicHost,
    port,
    user: config.pgUser,
    password,
    database: config.pgDb,
    concurrency,
    seconds,
    statsPath,
  });

  if (seconds === undefined) {
    process.once("SIGINT", () => {
      void handle.stop();
    });
    process.once("SIGTERM", () => {
      void handle.stop();
    });
  }

  const stats = await handle.done;
  console.log(JSON.stringify(stats, null, 2));
}

main().catch((e) => {
  console.error(`load: ${(e as Error).message}`);
  process.exit(1);
});
