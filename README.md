# Offshoot

**Fork a running Postgres database — memory, cache and disks — into an isolated, writable branch on your own virtax cluster, with no dump, no restore and no Postgres restart.**

**Result (run `2026-12-24t02-13-06z`, 5 paired runs — 1 cold, 4 warm):** a 486 MiB Postgres 17 database under 8 concurrent writers was forked into a branch that answered SQL in **1.47–2.23 s** (click→writable **1.49–2.24 s**); the slowest run (run 1) took **2.23 s** (capture 0.96 s · disk copy 0.12 s · start 0.33 s · first SQL 0.35 s) against a matched `pg_dump -Fc` + `createdb` + `pg_restore` baseline of **16.88 s** — **7.6× slower** (all 5 runs **7.6–12.8×**). **All 12 checks passed in all 5 runs**, including identical `pg_postmaster_start_time()` on writer and branch (Postgres never restarted), a holding ledger invariant with 1:1 transfer/event pairing, zero failed writer transactions during capture + fork, and fixture divergence witnesses (a committed pre-capture marker present on the branch, a post-capture marker absent, and a unique branch token absent from the writer and siblings). A raw virtax SDK control (bypassing the controller) ran 5/5 ok with median **1.228 s** (min 1.151 s, max 5.276 s) in the same conditions — informational only, not a gate.
→ **[Watch the 2:17 demo video](https://beyond-vibe.github.io/offshoot/demo/)** · **[Read the full case and checks in `EVIDENCE.md`](EVIDENCE.md)** · **[Open the static showcase](https://beyond-vibe.github.io/offshoot/)** · [machine-readable run](evidence/latest.json) · [virtax resource dump](evidence/virtax-2026-12-24t02-13-06z.txt) · [screenshot of the evidence page](docs/screenshots/evidence-1440.png)
*Mode and principal limitation:* 5 product runs (run 1 cold, runs 2–5 warm) on AWS `ap-southeast-1` with a single `m8i.xlarge` worker using **EC2 nested virtualization**, on a synthetic fixture. All product forks ran back-to-back under load first, then the direct SDK control, then the 5 matched baselines with load paused; every run and failure is listed (no averaging). Before run 1 the script performs one **unmeasured warm-up point capture and removal** (987 ms in this run) that resets virtax's accumulated memory layer: without it, the first capture after a host restart or restore can take 4–5 s and miss the ready/speed gates (two such failed recheck runs are kept in `evidence/deciding-test-2026-12-24t01-50-51z.json` and `...01-55-33z.json`). Point capture includes saving the guest memory layer to the pool and varies with memory state (0.42–0.96 s across measured product runs; one control run had a 4.58 s capture outlier). These are not bare-metal figures or a promise for other hardware or workloads.

**Evidence provenance.** The recorded run's `commit` field is `bb03fda` because the T23 recheck fixes (warm-up disclosure, parent-boundary fix, stale-check guard) were in the working tree when the run executed and were committed immediately after as `582a703`; later commits T24–T27 changed docs, showcase, video and the public repo URL constant, not fork/check/promotion behavior.

**Runnable entry point (local controller):** after [Running](#running), open **`http://127.0.0.1:4310`** — the workspace forks the writer, shows the timing and proof checks, and runs SQL only on branches. **`pnpm deciding-test --runs 5`** reproduces the evidence above on a live cluster.

**Try it in 60 seconds** (no cluster needed): (1) read [EVIDENCE.md](EVIDENCE.md) and the checks table (20 s); (2) open [evidence/latest.json](evidence/latest.json) and [evidence/virtax-2026-12-24t02-13-06z.txt](evidence/virtax-2026-12-24t02-13-06z.txt) to see the virtax point, disks, machine and port IDs captured before cleanup (20 s); (3) look at the two screens in [docs/screenshots/](docs/screenshots/) (10 s); (4) to change an input safely, run the stack and click **Fork from primary**, then run a preset in the branch SQL console — writes run only against the branch, never the writer (about 15 minutes to provision, see [Running](#running); the fork itself takes about 1.5–2.5 s).

---

## Product

**Who it is for.** Backend and platform engineers who run their own Postgres and need a production-sized copy to test a risky migration — or to give each coding agent a disposable database — without copying production or sharing one staging database.

**The problem.** `pg_dump` + restore takes minutes to hours and drifts; shared staging breaks when two migrations or agents collide; `CREATE DATABASE ... TEMPLATE` refuses while sessions are connected; DBLab thin clones need a ZFS host plus a Postgres restart and WAL recovery; Neon branches require moving production to a hosted service.

**Value proposition.** Offshoot uses a **virtax point** — a live snapshot of a running machine's memory and disks — as the branching primitive. Capture the point while the database is being written to, copy its frozen disks copy-on-write, start a machine from the point on an isolated network, and hand back a DSN. Postgres resumes the processes it was running: no restart, no recovery, no storage-engine integration.

**Why now.** virtax 0.1.19 ships memory copy-on-write points, instant disk copies, private networks, public ports and hibernate/wake behind one API; at the same time teams are running parallel coding agents and testing schema changes against real data volumes.

**Key insight.** A database branch does not need a database-specific cloning engine if the whole machine — memory and disks — can be forked. The integrity proof is as simple as it is strong: `pg_postmaster_start_time()` is unchanged, the ledger invariant holds, and writes after capture are absent from the branch.

## User Experience

- **Primary workflow.** Open the workspace (`/`) → the writer is selected and shows ledger total, live commit rate and Postgres start time → click **Fork from primary** → a new branch node appears in the lineage rail with an elapsed timer, then a `2.23 s` readout with four proportional step timings, copyable resource IDs and a DSN → run SQL (presets: risky migration, a write, a branch-only table, invariant check) on the branch → inspect the proof checks and event log → hibernate/wake, reset from the origin point, promote the branch to writer, or delete it.
- **Activation moment.** The branch is queryable before the reader expects a copy to exist — and `Postgres never restarted` shows PASS on the same screen.
- **Important interactions.** Guarded lifecycle actions (writer cannot be hibernated, reset, deleted; branches with children cannot be reset or deleted), confirm dialogs, copy-to-clipboard IDs and DSN, keyboard-driven dialog focus trap, live polling while an operation runs.
- **Differentiation.** Every other tool in the comparison copies data through the database or a filesystem. Offshoot forks the *machine that is running the database* and proves the absence of a restart.

## Innovation

What becomes possible that was difficult or slow before: a writable, isolated copy of a *running* Postgres with its memory already warm, in about a second, on your own servers, without ZFS, a database plugin, or a flagged `CREATE DATABASE`.

**Why not a thin wrapper.** The product is an orchestration and proof system built specifically around virtax primitives:

- capture a **point** of the running machine while it is under write load (`server/src/virtax/branches.ts:176` → `server/src/virtax/client.ts:282`);
- copy the point's frozen boot and data disks copy-on-write (`branches.ts:91-92` → `client.ts:292`);
- create and start a machine **from the point** on a separate private network (`branches.ts:101-123` → `client.ts:244-261`);
- allocate its own public port, then verify the branch both writes and serves via that port (`branches.ts:112-135`);
- promote by preflighting the stable writer port target and old-writer SQL marker, setting and verifying a unique target marker through the target's own port, allocating and verifying a fresh port for the old writer, persisting intent, re-pointing the stable writer port with `port.point`, and verifying control-plane readback + SQL marker identity through the stable port; on an acknowledged switch or verification failure it re-points the port back to the old writer and verifies readback + old marker (`branches.ts:470-620` → `client.ts:322`). Known limitation: if the `port.point` call applies the switch but its reply is lost, the controller currently treats the switch as unacknowledged, skips rollback verification and clears the intent (routing unknown; see Known limits).
- hibernate/wake idle branches (`branches.ts:201-225`), reset by re-forking from the stored origin point, and reconcile state on boot.

**What technology enables it.** virtax 0.1.19's point-with-memory (copy-on-write through its kernel module), instant disk copies, machine start from a point, isolated networks, public ports and hibernate/wake. See the sponsor integration map below.

## Hackathon Relevance

- **Event:** virtax Holiday Hackathon (21 December 2026 – 2 January 2027), judged by the virtax team on **what an entry does with virtax, how hard the problem is, and how well it is built** ([rules](https://virtax.dev/hackathon/)).
- **Prize target:** the overall prizes ($10,000 / $3,000 / $2,000). There are **no partner prizes** in this event. The product is positioned in the brief's **"Apps on top — managed databases"** idea; the brief says other ideas count too.
- **Sponsor integration map** (all SDK calls go through `server/src/virtax/client.ts`; routes and services never call virtax directly):

| virtax capability | What Offshoot does with it | Exact code |
|---|---|---|
| **Point** (snapshot with memory) | Captures the running writer under load; origin point kept for reset, children and cleanup; pre/post continuity and fixture witness markers recorded | `server/src/virtax/client.ts:291`, `server/src/virtax/branches.ts:308, 358`, `server/src/services/checks.ts:330` |
| **Disk copy-on-write** | Copies the point's frozen `boot` and `data` disks in parallel (`Promise.allSettled`, each disk id persisted immediately) | `server/src/virtax/client.ts:302`, `server/src/virtax/branches.ts:213-214` |
| **Machine from point** | Starts a branch from `image.point(point, {disk})` with its own data block on the isolated network; resumes Postgres in memory | `server/src/virtax/client.ts:250-267`, `server/src/virtax/branches.ts:230-251` |
| **Machine (OCI + image)** | Creates the primary from `docker.io/library/postgres:17` with a 10 GiB data disk | `server/src/virtax/provision.ts:83-125`, `server/src/virtax/client.ts:227-235` |
| **Network** | `offshoot-primary` and `offshoot-branches`: branches cannot reach the primary and vice versa; network name shown in the UI | `server/src/virtax/provision.ts:72-73`, `server/src/virtax/branches.ts:230`, `server/src/virtax/client.ts:195-202`, `server/src/routes/state.ts:10` |
| **Public port + `port.point`** | Stable writer port, per-branch own port, promotion by preflighting old/target markers, re-pointing the stable writer port, verifying target readback + SQL marker identity, and verified rollback after acknowledged switch/verification failures (lost-reply edge case disclosed); on-demand DSN endpoint | `server/src/virtax/client.ts:322-364`, `server/src/virtax/branches.ts:470-620`, `server/src/routes/machines.ts:41-81` |
| **Secrets** | Write-only store `offshoot-pg` injects `POSTGRES_PASSWORD` via `SecretRef`; inherited by branches through the point; DSNs fetched only on explicit copy | `server/src/virtax/provision.ts:74, 95-96`, `server/src/virtax/client.ts:204-222`, `web/src/api.ts` |
| **Hibernate / wake** | Idle branches release their worker and resume on the same port; Postgres start time stays unchanged | `server/src/virtax/branches.ts:403-459`, `server/src/virtax/client.ts:366-382` |
| **Exec inside OCI machines** | Runs `pg_dump` / `pg_restore` baselines as the `postgres` user inside the writer | `scripts/deciding-test.ts:42, 684`, `server/src/virtax/client.ts:420-429` |
| **Cluster/node reads** | Cluster build, node and worker counts in the header and evidence; raw SDK control in `scripts/sdk-control.ts` | `server/src/virtax/client.ts:431-443`, `server/src/routes/state.ts:59-81` |

- **How each judging criterion is addressed:**
  - *What it does with virtax:* the branch's existence, isolation, lifecycle, promotion and no-restart property all come from virtax primitives (table above); removing points/disk-copy/ports leaves the slow dump/restore baseline.
  - *How hard the problem is:* consistency of a live-forked database under concurrent writes, proof of no restart (`pg_postmaster_start_time()`), point-in-time boundary, divergence witnessed by fixture markers, promotion with preflight, identity verification and compensation after acknowledged failures (lost-reply edge case disclosed), cleanup and reconcile, all exercised through a real SDK against a real cluster.
  - *How well it is built:* typed TypeScript controller with a five-table SQLite state model (machines, events, settings, SQL runs, pending releases), zod-validated HTTP API, single mutation lock, failure compensation and writer-identity verification, 92 automated tests including security/misleading-output and load-gap tests, a designed accessible UI, and a reproducible deciding test (`pnpm deciding-test`). Evidence: [EVIDENCE.md](EVIDENCE.md), [docs/security-review.md](docs/security-review.md), [docs/design-review.md](docs/design-review.md).

## Provenance

- **Built during the hackathon:** all application code in this repository (`server/`, `web/`, `shared/`, `scripts/`, `fixtures/`, `infra/aws/`) was written during the virtax Holiday Hackathon (21 December 2026 – 2 January 2027) for this entry. The repository started empty at T01.
- **Reused third-party/open-source software:** virtax 0.1.19 cluster, SDK, `vx` CLI and installer (SDK/CLI/API Apache-2.0; core used as a deployed hackathon cluster under its license, not copied into this repo); `docker.io/library/postgres:17` official image; open-source npm packages listed in `package.json` with their licences (Fastify MIT, React MIT, Vite MIT, pg MIT, zod MIT, Vitest MIT, Fontsource fonts SIL OFL, virtax SDK Apache-2.0); the Ubuntu 24.04 AWS AMI and AWS services (EC2, S3, IAM, SSM).
- **What is new here:** the Offshoot controller, orchestration, data model, API, web UI, fixture/load generator, deciding test, AWS provisioning scripts, identity and documentation. The older `scripts/spike/fork-postgres.ts` and `SPIKE.md` are from this hackathon (T04) and are kept as de-risking evidence, not used at runtime.
- **AI tools used:** product planning, steering and architecture were prepared in `AGENTS.md`, `FOUNDER.md` and discovery/build notes under `~/common/discovery/virtax-holiday-2026/` (not part of this repository); an AI coding agent (opencode) executed tasks from those plans, wrote commits T01–T28, and ran the real-cluster tests and browser checks recorded here. The 2:17 demo video is a screen recording of the live controller and cluster with synthetic narration generated with edge-tts (a Microsoft neural TTS voice) and burned-in subtitles; no AI-generated images, music, or animated content are part of the entry. Every claim in this README maps to a recorded run, a test or code.

## Architecture

**System overview.** One Node.js 24 TypeScript controller (Fastify 5, `node:sqlite`, `pg`, virtax SDK) runs on the operator's machine, serves the built React 19 SPA at `127.0.0.1:4310`, and talks gRPC to the virtax control node on AWS plus SQL to Postgres machines through allocated public ports. The AWS cluster is provisioned by `infra/aws/*.sh`: one `m7i.large` control + ingress instance, one `m8i.xlarge` worker with EC2 nested virtualization enabled, an S3 bucket as the virtax pool, two Elastic IPs, and a security group restricted to the operator's IP. A live-fork run creates a point, two disk copies, a machine and a port, and records a per-fork divergence witness in the fixture schema; the evidence page reads the latest deciding-test JSON.

- **Major components:** `server/src/virtax/{client,provision,branches}.ts` own all virtax calls and the fork/lifecycle state machine; `server/src/services/{checks,load,deciding-runs,evidence}.ts` own SQL facts/checks, load sampling, run aggregation and evidence files; `server/src/routes/*` own the HTTP contract; `shared/` holds types, zod schemas and constants; `web/src` is the SPA; `scripts/deciding-test.ts` runs the repeated proof, `scripts/sdk-control.ts` the raw SDK control; `infra/aws/` provisions and tears down AWS.
- **Backend decision.** A backend is required (secrets, privileged orchestration, persistence, SQL verification, evidence) — see `ARCHITECTURE.md` in the build notes for the full alternatives matrix. Node/TypeScript was chosen because virtax's first-class SDK and gRPC protos are TypeScript, `pg` and the React UI share types via `shared/`, and Node 24's built-in SQLite removes native build steps. Alternatives rejected: frontend-only (cannot hold keys), serverless/edge (no long-lived gRPC + local SQLite), Rust (no SDK advantage, more code for the same product), Python (weaker end-to-end types).
- **Data flow (fork):** `POST /api/branches` → mutex → row `creating` + events → `machine.capture` (point) → parallel `disk.copy` boot/data → `image.point` + `machine.create` on `offshoot-branches` → `port.allocate` → `machine.until("running")` → `SELECT 1` on the branch port → row `running` with timings; failures mark `failed` and compensate.
- **External services:** virtax control API (`VIRTAX_API:7400`), Postgres ports (30000–32767), AWS EC2/S3/IAM/SSM. No AI/LLM services, no analytics, no telemetry.
- **Frontend/backend boundary:** the SPA never calls virtax or Postgres directly; every action is an authenticated-by-locality HTTP call to the controller, which is the only holder of the virtax key and Postgres password.
- **Technical decisions and trade-offs:** see [docs/security-review.md](docs/security-review.md), [docs/design-review.md](docs/design-review.md), and the build package `DECISIONS.md` (D01–D42) in the discovery folder.

**Live-fork sequence** — what one click does, and where the 2.23 s goes (`docs/diagrams/fork-sequence.svg` · `docs/diagrams/src/fork-sequence.html`):

![Fork sequence: controller, virtax cluster and branch Postgres across capture, disk copy, start and first SQL](docs/diagrams/fork-sequence.png)

**Lineage and promotion** — one stable writer port moves between machines; every machine keeps its own port, disks and history (`docs/diagrams/lineage-promote.svg` · `docs/diagrams/src/lineage-promote.html`):

![Lineage and promotion: before the writer port routes to primary and branch b-60de has its own port; after promotion the writer port routes to b-60de and primary keeps running on a new port](docs/diagrams/lineage-promote.png)

See [docs/architecture.md](docs/architecture.md) for the component and data-flow notes that accompany the two diagrams.

## Running

**Prerequisites:** Node.js 24.x, pnpm 11.x, git, `jq`, an AWS CLI profile authenticated to an account with EC2/S3/IAM/SSM permissions and credits (the recorded run used `ap-southeast-1`), an SSH key at `~/.ssh/id_ed25519` (public key imported by `provision.sh`), and `curl`. The virtax cluster needs no license key for a hackathon entry.

**Install:**
```sh
git clone https://github.com/beyond-vibe/offshoot.git   # public repo
cd offshoot
pnpm install
cp .env.example .env                                # the AWS install script fills VIRTAX_API / VIRTAX_API_KEY / OFFSHOOT_PUBLIC_HOST
```

**Environment variables** (`.env.example` is committed; `.env` is gitignored):

| Variable | Meaning |
|---|---|
| `VIRTAX_API` | virtax control API host (`<control-eip>`, port 7400 plain gRPC, no scheme) — written by `infra/aws/install-virtax.sh` |
| `VIRTAX_API_KEY` | virtax operator API key (0600 `.env`; from `infra/aws/.virtax-state/api-key`) — written without printing |
| `OFFSHOOT_PUBLIC_HOST` | public host used to build DSNs and connect to Postgres ports (control Elastic IP) |
| `OFFSHOOT_HOST` / `OFFSHOOT_PORT` | controller bind; defaults `127.0.0.1` / `4310` (loopback only) |
| `OFFSHOOT_DATA_DIR` | local runtime state: `.offshoot/` SQLite, secrets, load stats (gitignored) |
| `OFFSHOOT_MAX_BRANCHES` | branch guard rail, default 6 |
| `OFFSHOOT_ALLOW_REMOTE` | set `1` only to bind a non-loopback address — no authentication, exposes DSNs |
| `OFFSHOOT_PORT_RANGE` / `OFFSHOOT_PG_DB` / `OFFSHOOT_PG_USER` | virtax port range name, database `appdb`, user `postgres` |

**Bring up the cluster and primary** (about 8–10 minutes the first time; ~$10/day while running):
```sh
bash infra/aws/provision.sh        # VPC/default subnet, SG (operator IP), EIPs, S3 bucket, IAM role, two instances
bash infra/aws/install-virtax.sh   # installs virtax 0.1.19 (control+ingress+worker), vx, writes .env
pnpm setup:primary                 # creates Postgres 17 primary, data disk, writer port, seeds 1.4M rows (~475 MiB)
pnpm load --seconds 30             # optional invariant-preserving write load (concurrent with the UI or deciding test)
pnpm start                         # controller + built SPA on http://127.0.0.1:4310
```
Pause/resume/teardown: `bash infra/aws/stop.sh`, `bash infra/aws/start.sh` (refreshes operator-IP rule and ingress secondary address), `bash infra/aws/refresh-ip.sh` after your public IP changes, `bash infra/aws/teardown.sh --yes --purge-bucket`. The AWS scripts are idempotent; all resources are tagged `offshoot=1`.

**Development / checks:**
```sh
pnpm typecheck        # tsc for server/shared/scripts and web
pnpm test             # 92 vitest tests (unit, fake-virtax orchestration, API, evidence, security)
pnpm build:web        # Vite production build served by the controller
pnpm check            # typecheck + test + web build
pnpm dev              # Vite dev server (5173, proxies /api) + tsx watch controller
pnpm deciding-test --runs 5   # 5 paired runs + control; updates evidence/latest.json and EVIDENCE.md (~3 min)
```

## Demo

- **Recorded result:** [EVIDENCE.md](EVIDENCE.md) and the Evidence page at `http://127.0.0.1:4310/evidence` render the latest run; screenshots in [docs/screenshots/](docs/screenshots/). A static showcase page is generated from the same evidence (`pnpm showcase:build`) and published at https://beyond-vibe.github.io/offshoot/ — a recorded snapshot, not a live demo.
- **Live local flow (about 60 seconds once the stack is up):** start `pnpm load --seconds 60` in one terminal and `pnpm start` in another → open `http://127.0.0.1:4310/` → click **Fork from primary** → watch the creating timer, then the measured readout (1.5–2.5 s observed) and PASS checks → choose **Risky migration** (~14k rows; 0.8–4.6 s observed on this fixture, under the 10 s console timeout) or **Branch-only table** and click **Run** → see the result table and the writer's checks stay green → try **Hibernate** / **Wake**, **Promote to writer** (then promote `primary` back), **Reset**, **Delete**.
- **What the judge should try first:** open the Evidence page, then fork and run **Try a write** or **Branch-only table** on the branch; see the paired transfer/event check stay green, the `Pre-capture marker present`, `Post-capture marker absent` and `Branch token stays on the branch` witness checks pass, and compare with the writer's `Ledger total`.
- **Required setup:** the AWS cluster and primary above. The controller has no login because it binds `127.0.0.1`. There is no permanently hosted live instance; the repo is self-contained and the recorded evidence is readable without running anything.

## Verification

| Claim | Status | How to check |
|---|---|---|
| Fork of a running Postgres resumes in-memory processes without restart | **Real, live on AWS virtax** | `evidence/latest.json` → `runs[].continuity` (parent start before/after capture equals branch start) and `no-restart` check (`2026-12-24T01:47:41Z`); re-run `pnpm deciding-test --runs 5` |
| Branch data is consistent at the capture instant | **Real** | `ledger-total` + `paired-rows` checks on the branch (ledger 2,000,000,000; 0 unmatched transfers, 0 orphan events, 0 duplicate pairs) |
| Writer had zero failed transactions during capture + fork | **Real** | `primary-failures` check (0 failed in the window); load stats in `.offshoot/load-stats.json` |
| Branch writes stay isolated; post-capture writes are absent | **Real** | fixture witness checks `witness-pre`, `witness-post`, `branch-token` (pre marker present on branch, post marker absent, unique branch token absent on parent/siblings), `negative`, `point-in-time`; SQL console on branch vs 403 on writer |
| Timing vs baseline | **Real, 5 paired runs (1 cold, 4 warm)** | slowest headline `readyMs` 2227 vs `baselineMs` 16879 (7.6×); all runs 7.6–12.8×; click→writable 1486–2242 ms; see `runs[]`, disclosed unmeasured warm-up, and caveats in `EVIDENCE.md` |
| Direct raw-SDK control (informational) | **Real, 5 runs, not a gate** | `directSdkControl`: 5/5 ok, median 1228 ms (min 1151, max 5276); `scripts/sdk-control.ts` |
| Load during fork (gap/latency phases) | **Real** | `runs[].load.phases` (before/during/after committed, failed, p50/p95, longest no-commit gap; all failures exposed) and `server/test/load.test.ts` (synthetic 400 ms pause detected) |
| virtax resource IDs | **Real, captured before cleanup** | `evidence/virtax-2026-12-24t02-13-06z.txt` (point, disks, machine, ports, network outputs for all 5 runs); branches are deleted after each run, so IDs are historical — re-run to observe new live resources with `vx` |
| Lifecycle (hibernate/wake/promote/reset/delete) | **Real** | Browser E2E on the cluster (T14/T17 and T23 recheck: restart continuity, child of edited branch, hibernate/wake, reset, delete, promote A→B→A with marker/addr DSN identity); API + orchestration tests |
| Controller API, state machine, validation | **Real** | `pnpm test` (92 tests; fake `VirtaxOps` for deterministic failure paths) |
| Fixture data | **Synthetic** (not user data) | `fixtures/schema.sql`, `fixtures/seed.sql`; ledger invariant checked |
| Load generator | **Real Postgres writes**, with `synchronous_commit=off` on the fixture primary | `server/src/services/load.ts`; caveat recorded in evidence |
| Static showcase / README evidence snapshot | **Recorded snapshot**, not a live app | `showcase/` generated from `evidence/latest.json` (Wave 3), labelled as such |
| Mocked functionality in the core | **None** | Every fork/copy/port/machine/SQL/check call in the product path goes to the real cluster; only unit tests use an in-memory fake |
| Onchain | Not applicable | Offshoot is a self-hosted database tool; no chain component |

## Security and Reliability

Offshoot is a single-operator tool. The controller binds `127.0.0.1` and has no authentication by design; do not expose it. It holds the virtax operator API key and the Postgres password in gitignored files (`.env` 0600, `.offshoot/secrets.json` 0600) and injects the password into the primary through a virtax secret store. Secrets are never logged, never written to events or evidence, and the static showcase contains none of them. `/api/state` exposes only endpoint metadata (host and port, never a password or DSN); the full DSN is returned on demand by `GET /api/machines/:id/dsn` (stable writer port for the verified writer, own port for a branch, 409 `writer-blocked` if writer state is blocked or ambiguous), the UI masks endpoints until **Copy DSN** is clicked, and if the clipboard is denied a dialog shows the DSN in a read-only selected input for manual copy.

The SQL console runs only on non-writer branches, accepts one statement per request (≤ 20 KB, 10 s timeout, 200-row response cap), and rejects transaction control, `COPY`, `ALTER SYSTEM` and database-level DDL. The writer and any branch with children are protected from delete/reset (409), and a server-side branch limit plus a single mutation lock prevent runaway forks. Evidence files are read only after a strict run-id check and path containment check. AWS access is limited by a security group that admits only the operator's current IP; resources are tagged `offshoot=1` and destroyed by `infra/aws/teardown.sh`.

Failure handling: forks persist each successful disk copy and journal every failed release in `pending_releases`; promote preflights the old writer and target markers, persists its intent, re-points the stable writer port, verifies target readback and SQL marker identity, rolls back with verified old identity when an acknowledged switch or verification fails, and sets `writer_blocked` (fencing mutations/SQL, banner + Reconcile in the UI) if rollback also fails; reconcile on boot retries pending releases, completes interrupted promotions/deletes, marks rows whose resources vanished and never auto-deletes unknown resources; a cluster outage marks nothing failed. Known limitation: if the `port.point` call applies the switch but its reply is lost, the controller currently treats the switch as unacknowledged, skips rollback verification and clears the intent; routing in that case is unknown (not yet covered by a test). Full DSNs are only returned on demand (`GET /api/machines/:id/dsn`), never in `/api/state`. See [docs/security-review.md](docs/security-review.md) for the threat table, residual risks and test evidence; [docs/verification.md](docs/verification.md) records the final verification.

Known limits: the same Postgres password is inherited by every branch; public branch ports use password auth over plain TCP inside the operator-IP allowlist (fine for synthetic fixture data, not for sensitive production data); resource releases that fail are journaled in `pending_releases` (surfaced in the UI and retried by reconcile) rather than silently dropped; if the `port.point` call applies the switch but its reply is lost, the controller treats the switch as unacknowledged, skips rollback verification and clears the intent, so routing is unknown (not yet covered by a test).

## Limitations and Roadmap

- **Repeated runs, ordering, warm-up, nested CPU.** Five paired runs (run 1 cold, runs 2–5 warm) on one `m8i.xlarge` EC2 instance with nested virtualization, not bare metal. All 5 forks ran back-to-back under live load first, then the raw SDK control, then the 5 matched baselines with load paused; the paired baseline therefore includes the few hundred transfers from all five load runs, and no restore dirtied memory before a measured fork. Slowest run 2.23 s vs 16.88 s (7.6×); all runs 7.6–12.8×; click→writable 1.49–2.24 s. Absolute times vary with storage and memory state: virtax point capture saves the guest memory layer to the pool, and the first capture after a host restart or a restore can take 4–5 s (two such cold runs failed the ready/speed gates during the T23 recheck and are kept in `evidence/deciding-test-2026-12-24t01-50-51z.json` and `...01-55-33z.json`); the final script does one disclosed unmeasured warm-up capture and removal before run 1. Without that warm-up, expect the first fork after a restore/restart to be slower. Direct SDK control median 1.228 s vs slowest product fork 2.23 s: the controller adds continuity/witness/check work and is not claimed to be faster than the raw platform. The proof checks (no restart, invariant, isolation) are independent of timing.
- **Single worker.** The cluster has one worker, so live migration across workers is not demonstrated; points and branches still fork on that worker and hibernate/wake.
- **Promotion lost-reply edge case.** Rollback verification covers acknowledged switch/verification failures and failed rollback (`writer_blocked`). If `port.point` applies the switch but its reply is lost, the current controller treats the switch as unacknowledged, skips rollback verification and clears the intent; routing in that case is unknown. A lost-reply test that verifies the old route or blocks mutations until reconcile is not yet implemented.
- **Postgres 17 only**, no data masking, no continuous replication/CDC, no automatic migration diffing or CI app. Branches are point-in-time snapshots and do not follow later writer changes.
- **Same password across branches**, and plain TCP to public Postgres ports (restricted by security group).
- **Open virtax issues** #1935 (64 memory layers per region after 63 point captures) and #1936 (each capture adds a 64 MiB disk layer) accumulate in the S3 pool across capture loops. Observed during T23: after roughly 100 fork/capture operations the 100 GiB pool reached its 50 GiB reserve (48.7 GiB free), existing-disk writes stalled and a branch delete deadlocked until the hosts were restarted; the journaled pending release cleared on startup reconcile after restart, and a fresh cluster used 2.9 GiB. The UI/API cap active branches at 6 and branches delete their origin point with them, but long-lived heavy capture loops need pool headroom or a fresh cluster.
- **Cleanup is journaled, not best-effort.** Every failed resource release is stored in `pending_releases`; the UI shows a cleanup banner with **Retry cleanup** (reconcile retries against live inventory and clears resources that are already gone), failed deletes keep their row until pending releases are cleared, and reset validates its origin point before touching the running branch. Unknown cluster resources that Offshoot never recorded are still not deleted by reconcile.
- **No hosted live demo.** Judges can read the evidence and reproduce on their own cluster; the static showcase is a snapshot.
- **Roadmap:** multi-worker fork/move; masked branches; branch expiry; CI/GitHub integration; multi-engine support; auth and multi-user teams; a tuned benchmark suite across more workers and hardware.

## Licence

Apache-2.0 (`LICENSE`) for Offshoot's own code. virtax is used as a deployed cluster and SDK under its own licences (SDK/CLI/API Apache-2.0; core source-available under PolyForm Noncommercial with the Virtax Small Company Exception). Trademarks belong to their owners.
