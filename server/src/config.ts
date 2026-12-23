import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";

export const ROOT = resolve(import.meta.dirname, "../..");

export interface SecretsFile {
  pgPassword?: string;
}

export interface Config {
  root: string;
  host: string;
  port: number;
  publicHost: string | undefined;
  dataDir: string;
  dbPath: string;
  secretsPath: string;
  evidenceDir: string;
  latestEvidencePath: string;
  maxBranches: number;
  allowRemote: boolean;
  portRange: string;
  pgDb: string;
  pgUser: string;
  virtaxApi: string | undefined;
  virtaxApiKey: string | undefined;
  virtaxConfigured: boolean;
}

export function loadDotEnv(root: string = ROOT): void {
  const file = join(root, ".env");
  if (existsSync(file)) process.loadEnvFile(file);
}

function intEnv(value: string | undefined, fallback: number, name: string, min: number, max: number): number {
  if (value === undefined || value === "") return fallback;
  if (!/^[0-9]+$/.test(value)) throw new Error(`${name} must be an integer, got "${value}"`);
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${name} must be between ${min} and ${max}, got ${value}`);
  return n;
}

function trimmed(value: string | undefined): string | undefined {
  const v = value?.trim();
  return v ? v : undefined;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env, root: string = ROOT): Config {
  const host = trimmed(env.OFFSHOOT_HOST) ?? "127.0.0.1";
  const port = intEnv(env.OFFSHOOT_PORT, 4310, "OFFSHOOT_PORT", 1, 65535);
  const dataDirRaw = trimmed(env.OFFSHOOT_DATA_DIR) ?? ".offshoot";
  const dataDir = isAbsolute(dataDirRaw) ? dataDirRaw : resolve(root, dataDirRaw);
  const allowRemote = trimmed(env.OFFSHOOT_ALLOW_REMOTE) === "1";
  if (host !== "127.0.0.1" && host !== "localhost" && host !== "::1" && !allowRemote) {
    throw new Error(`OFFSHOOT_HOST=${host} is not loopback; set OFFSHOOT_ALLOW_REMOTE=1 to bind a non-loopback address`);
  }
  const virtaxApi = trimmed(env.VIRTAX_API);
  const virtaxApiKey = trimmed(env.VIRTAX_API_KEY);
  return {
    root,
    host,
    port,
    publicHost: trimmed(env.OFFSHOOT_PUBLIC_HOST),
    dataDir,
    dbPath: join(dataDir, "offshoot.sqlite"),
    secretsPath: join(dataDir, "secrets.json"),
    evidenceDir: join(root, "evidence"),
    latestEvidencePath: join(root, "evidence", "latest.json"),
    maxBranches: intEnv(env.OFFSHOOT_MAX_BRANCHES, 6, "OFFSHOOT_MAX_BRANCHES", 1, 20),
    allowRemote,
    portRange: trimmed(env.OFFSHOOT_PORT_RANGE) ?? "ports",
    pgDb: trimmed(env.OFFSHOOT_PG_DB) ?? "appdb",
    pgUser: trimmed(env.OFFSHOOT_PG_USER) ?? "postgres",
    virtaxApi,
    virtaxApiKey,
    virtaxConfigured: Boolean(virtaxApi && virtaxApiKey),
  };
}

export function readSecrets(config: Pick<Config, "secretsPath">): SecretsFile {
  if (!existsSync(config.secretsPath)) return {};
  try {
    return JSON.parse(readFileSync(config.secretsPath, "utf8")) as SecretsFile;
  } catch {
    throw new Error(`cannot read ${config.secretsPath}; it is not valid JSON`);
  }
}

export function writeSecrets(config: Pick<Config, "secretsPath">, secrets: SecretsFile): void {
  mkdirSync(dirname(config.secretsPath), { recursive: true });
  writeFileSync(config.secretsPath, JSON.stringify(secrets, null, 2) + "\n", { mode: 0o600 });
  chmodSync(config.secretsPath, 0o600);
}

export function ensurePgPassword(config: Pick<Config, "secretsPath">): string {
  const existing = readSecrets(config).pgPassword;
  if (existing) {
    try {
      chmodSync(config.secretsPath, 0o600);
    } catch {
      /* ignore */
    }
    return existing;
  }
  const password = randomBytes(24).toString("hex");
  writeSecrets(config, { ...readSecrets(config), pgPassword: password });
  return password;
}

export function gitCommit(root: string = ROOT): string {
  if (process.env.OFFSHOOT_COMMIT) return process.env.OFFSHOOT_COMMIT;
  try {
    return execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  } catch {
    return "unknown";
  }
}
