import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig, loadDotEnv, readSecrets, ROOT } from "../config.ts";
import { openDb } from "../db.ts";
import { State } from "../state.ts";
import { connectVirtax, createVirtaxOps } from "../virtax/client.ts";
import { provisionPrimary } from "../virtax/provision.ts";
import { reconcile } from "../virtax/branches.ts";
import { createPgOps, readFacts } from "../services/checks.ts";
import { formatInt } from "../services/checks.ts";

const DEFAULT_SEED_TRANSFERS = 1_400_000;

async function main(): Promise<void> {
  loadDotEnv();
  const config = loadConfig();
  if (!config.publicHost) throw new Error("OFFSHOOT_PUBLIC_HOST is not set (.env)");
  if (!config.virtaxConfigured) throw new Error("VIRTAX_API and VIRTAX_API_KEY are required (.env)");
  const password = readSecrets(config).pgPassword;
  const db = openDb(config.dbPath);
  const state = new State(db);
  const client = await connectVirtax();
  const ops = createVirtaxOps(client);

  // ensure password exists before sql ops below
  const { ensurePgPassword } = await import("../config.ts");
  const pgPassword = ensurePgPassword(config);
  void password;

  const sql = createPgOps({ host: config.publicHost, user: config.pgUser, password: pgPassword, database: config.pgDb });
  try {
    const { machine, created } = await provisionPrimary({ ops, state, config, sql });
    console.log(
      `${created ? "created" : "exists"}: primary machine ${machine.machineId} on port ${machine.port}; writer port ${state.getSetting("writer_port")}`,
    );
    const rec = await reconcile({ ops, state });
    console.log(
      `reconcile: writer ${state.getSetting("writer_machine_id") ?? "?"} ${rec.writerOk ? "verified" : "BLOCKED"}${rec.writerBlocked ? ` (${rec.writerBlocked})` : ""}; checked ${rec.checked}, marked failed ${rec.markedFailed}`,
    );

    const schemaSql = readFileSync(join(ROOT, "fixtures/schema.sql"), "utf8");
    if (state.getSetting("seeded") === "1" && machine.port) {
      // Idempotent: add any new fixture tables (e.g. offshoot_marker) to the primary without reseeding.
      await sql.query(machine.port, schemaSql, [], 120_000);
    }

    if (state.getSetting("seeded") !== "1") {
      const transfers = Number(process.env.OFFSHOOT_SEED_TRANSFERS ?? DEFAULT_SEED_TRANSFERS);
      if (!Number.isInteger(transfers) || transfers < 10_000 || transfers > 10_000_000) {
        throw new Error("OFFSHOOT_SEED_TRANSFERS must be an integer between 10000 and 10000000");
      }
      const port = Number(state.getSetting("writer_port"));
      // Fixture tuning: commits do not wait for a WAL fsync, so the synthetic write load exercises row changes
      // rather than nested storage flush latency. The consistency claim rests on the atomic snapshot, not on this.
      await sql.query(port, "ALTER SYSTEM SET synchronous_commit = off", [], 60_000);
      await sql.query(port, "SELECT pg_reload_conf()", [], 60_000);
      console.log(`seeding fixture (${formatInt(transfers)} transfers + events) on port ${port}...`);
      const schema = readFileSync(join(ROOT, "fixtures/schema.sql"), "utf8");
      await sql.query(port, schema, [], 120_000);
      const seed = readFileSync(join(ROOT, "fixtures/seed.sql"), "utf8").replaceAll("{{COUNT}}", String(transfers));
      const t0 = performance.now();
      await sql.query(port, seed, [], 600_000);
      console.log(`seed SQL done in ${Math.round((performance.now() - t0) / 1000)} s`);

      const [sizeRow] = await sql.query<{ bytes: string }>(
        port,
        "SELECT (pg_total_relation_size('accounts') + pg_total_relation_size('transfers') + pg_total_relation_size('events'))::text AS bytes",
      );
      const facts = await readFacts(sql, port);
      const bytes = Number(sizeRow?.bytes ?? 0);
      state.setSetting("expected_total", facts.total);
      state.setSetting("seed_max_transfer_id", facts.max_transfer_id);
      state.setSetting("seed_accounts", String(facts.accounts));
      state.setSetting("seed_transfers", facts.transfers);
      state.setSetting("seed_events", facts.events);
      state.setSetting("fixture_dataset_bytes", String(bytes));
      state.setSetting("seeded", "1");
      console.log(
        `seeded: dataset ${(bytes / 1024 / 1024).toFixed(1)} MiB, accounts ${formatInt(facts.accounts)}, transfers ${formatInt(facts.transfers)}, events ${formatInt(facts.events)}, ledger total ${formatInt(facts.total)}`,
      );
      if (bytes < 400 * 1024 * 1024) {
        console.warn("WARNING: fixture is below the 400 MiB target; raise OFFSHOOT_SEED_TRANSFERS and re-seed for a meaningful baseline");
      }
    } else {
      const port = Number(state.getSetting("writer_port"));
      const facts = await readFacts(sql, port);
      console.log(
        `already seeded: dataset ${(Number(state.getSetting("fixture_dataset_bytes") ?? 0) / 1024 / 1024).toFixed(1)} MiB, ledger total ${formatInt(facts.total)}, invariant ${facts.total === state.getSetting("expected_total") ? "holds" : "BROKEN"}`,
      );
    }
  } finally {
    await ops.close();
    await sql.close?.();
    state.close();
  }
}

main().catch((e) => {
  console.error(`setup-primary: ${(e as Error).message}`);
  process.exit(1);
});
