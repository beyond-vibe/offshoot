# Offshoot

**Fork a running Postgres database, memory and disks included, into an isolated, writable branch on your own virtax cluster without dumping, restoring or restarting Postgres.**

**Result:** a 486 MiB Postgres 17 database under 8 concurrent writers was forked into a branch that answered SQL in **1.47 to 2.23 s** (click to writable **1.49 to 2.24 s**). A matched `pg_dump -Fc` + `createdb` + `pg_restore` baseline took **12.50 to 19.18 s**. The slowest fork took **2.23 s** against a **16.88 s** baseline, **7.6× faster**; all five runs were 7.6 to 12.8× faster. **All 12 checks passed in all 5 runs**, including identical `pg_postmaster_start_time()` on writer and branch, a holding ledger invariant with 1:1 transfer/event pairing, zero failed writer transactions during capture and fork, and fixture witness markers that show post-capture writes stayed out of the branch. A raw virtax SDK control (bypassing the controller) ran 5/5 ok with median **1.228 s** (min 1.151 s, max 5.276 s); it is informational, not a gate.

**[Watch the 2:17 demo video](https://beyond-vibe.github.io/offshoot/demo/)** · **[Read the full evidence](EVIDENCE.md)** · **[Open the static showcase](https://beyond-vibe.github.io/offshoot/)** · [machine-readable run](evidence/latest.json) · [virtax resource dump](evidence/virtax-2026-12-24t02-13-06z.txt) · [evidence screenshot](docs/screenshots/evidence-1440.png)

## What it does

Backend and platform engineers often need a full-size copy of a running Postgres database: to test a risky migration, reproduce a bug, or give each coding agent its own database. The usual options all have a cost. `pg_dump` and restore takes seconds to minutes and loses the running process. Shared staging breaks when two people or agents change it at once. `CREATE DATABASE ... TEMPLATE` refuses while sessions are connected. Thin clones need a storage host and a Postgres restart or WAL recovery. Hosted branching services ask you to move production to them.

Offshoot takes a different route. It captures a virtax point of the running machine, including memory and disks, while the database is under write load. It copies the frozen disks copy-on-write, starts a new machine from the point on an isolated network, and returns a DSN. Postgres resumes the processes it was already running. The branch is writable, has its own port, and can be hibernated, reset, promoted to writer, or deleted.

The practical result is a real, writable copy in about two seconds instead of a long restore. That changes how often a team can afford to test against production-sized data, and it gives each migration or coding agent its own database without sharing one staging instance.

## How it works

One fork does four things:

1. **Capture a point.** The controller calls `machine.capture` on the running writer while load is running. The point freezes memory and disks at one instant.
2. **Copy the disks.** The point's boot and data disks are copied copy-on-write in parallel.
3. **Start a branch machine.** A new machine starts from the point on the isolated `offshoot-branches` network, gets its own public port, and waits for `SELECT 1`.
4. **Verify continuity and witness.** The branch's `pg_postmaster_start_time()` must match the parent's start before and after capture. The fixture checks also prove the ledger invariant, 1:1 transfer/event pairing, and that writes after capture are absent from the branch.

![Fork sequence: controller, virtax cluster and branch Postgres across capture, disk copy, start and first SQL](docs/diagrams/fork-sequence.png)

The diagram source is [docs/diagrams/src/fork-sequence.html](docs/diagrams/src/fork-sequence.html) and the SVG is [docs/diagrams/fork-sequence.svg](docs/diagrams/fork-sequence.svg).

**Promotion and lifecycle.** Every machine keeps its own port. One stable writer port points at the current writer. Promotion preflights the stable port target and old-writer SQL marker, sets and verifies a unique target marker through the target's own port, allocates and verifies a fresh port for the old writer, persists intent, re-points the stable writer port, and verifies control-plane readback and SQL marker identity through the stable port. On an acknowledged switch or verification failure it points the port back to the old writer and verifies readback and the old marker. If rollback fails, it blocks mutations and SQL (`writer_blocked`) and keeps the intent for reconcile.

Known limitation: if `port.point` applies the switch but its reply is lost, the controller treats the switch as unacknowledged, skips rollback verification and clears the intent. Routing in that case is unknown. A lost-reply test is not yet implemented.

Branches can hibernate and wake on the same port with the same Postgres start time. Reset re-forks from the stored origin point after validating it. Delete removes the branch machine, disks, port and origin point, and journals any failed release in `pending_releases` for reconcile to retry.

![Lineage and promotion: before the writer port routes to primary and branch b-60de has its own port; after promotion the writer port routes to b-60de and primary keeps running on a new port](docs/diagrams/lineage-promote.png)

The diagram source is [docs/diagrams/src/lineage-promote.html](docs/diagrams/src/lineage-promote.html) and the SVG is [docs/diagrams/lineage-promote.svg](docs/diagrams/lineage-promote.svg). More detail is in [docs/architecture.md](docs/architecture.md).

### virtax integration

All SDK calls go through `server/src/virtax/client.ts`; routes and services never call virtax directly.

| virtax capability | What Offshoot does with it | Code |
|---|---|---|
| **Point** (snapshot with memory) | Captures the running writer under load; keeps the origin point for reset, children and cleanup; records pre/post continuity and fixture witness markers | `server/src/virtax/client.ts:291`, `server/src/virtax/branches.ts:308, 358`, `server/src/services/checks.ts:330` |
| **Disk copy-on-write** | Copies the point's frozen boot and data disks in parallel; persists each disk id immediately | `server/src/virtax/client.ts:302`, `server/src/virtax/branches.ts:213-214` |
| **Machine from point** | Starts a branch from `image.point(point, {disk})` with its own data block on the isolated network; resumes Postgres in memory | `server/src/virtax/client.ts:250-267`, `server/src/virtax/branches.ts:230-251` |
| **Machine (OCI + image)** | Creates the primary from `docker.io/library/postgres:17` with a 10 GiB data disk | `server/src/virtax/provision.ts:83-125`, `server/src/virtax/client.ts:227-235` |
| **Network** | `offshoot-primary` and `offshoot-branches` keep branches away from the primary and from each other | `server/src/virtax/provision.ts:72-73`, `server/src/virtax/branches.ts:230`, `server/src/virtax/client.ts:195-202`, `server/src/routes/state.ts:10` |
| **Public port + `port.point`** | Stable writer port, per-branch own port, promotion with preflight, readback and SQL marker verification, and rollback after acknowledged failures (lost-reply edge case disclosed above) | `server/src/virtax/client.ts:322-364`, `server/src/virtax/branches.ts:470-620`, `server/src/routes/machines.ts:41-81` |
| **Secrets** | Write-only store `offshoot-pg` injects `POSTGRES_PASSWORD` via a `SecretRef`; branches inherit it through the point; DSNs are fetched only on explicit copy | `server/src/virtax/provision.ts:74, 95-96`, `server/src/virtax/client.ts:204-222`, `web/src/api.ts` |
| **Hibernate / wake** | Idle branches release their worker and resume on the same port with the same Postgres start time | `server/src/virtax/branches.ts:403-459`, `server/src/virtax/client.ts:366-382` |
| **Exec inside OCI machines** | Runs the `pg_dump` and `pg_restore` baselines as the `postgres` user inside the writer | `scripts/deciding-test.ts:42, 684`, `server/src/virtax/client.ts:420-429` |
| **Cluster and node reads** | Shows cluster build, node and worker counts in the header and evidence; runs the raw SDK control | `server/src/virtax/client.ts:431-443`, `server/src/routes/state.ts:59-81` |

## Using Offshoot

Open the workspace at `http://127.0.0.1:4310`. The writer is selected and shows the ledger total, live commit rate and Postgres start time.

1. Click **Fork from primary**. A branch appears in the lineage rail with an elapsed timer, then a measured readout with four step timings, copyable resource IDs and a DSN.
2. Run SQL on the branch. Presets cover a risky migration, a write, a branch-only table and an invariant check. The writer stays read-only.
3. Read the proof panel. It checks the ledger total, 1:1 transfer/event pairing, no restart, point-in-time boundary, and the pre-capture, post-capture and branch witness markers. The events panel shows each fork step.
4. Use the lifecycle actions: hibernate or wake, reset from the origin point, promote to writer, or delete. The writer cannot be hibernated, reset or deleted, and a branch with children cannot be reset or deleted. Confirm dialogs, keyboard focus handling, on-demand DSN copy, a clipboard-denied dialog and a pending-release banner with **Retry cleanup** cover the edge cases.

The Evidence page at `/evidence` shows the latest recorded run: verdict, runs table, checks, facts, raw SDK control, virtax resources and caveats.

## Evidence

| What was measured | Result |
|---|---|
| Fork under 8 concurrent writers | 1.47 to 2.23 s; click to writable 1.49 to 2.24 s |
| Matched dump and restore | 12.50 to 19.18 s; slowest fork 2.23 s vs 16.88 s baseline = 7.6×; all five runs 7.6 to 12.8× |
| Checks | 12/12 in all 5 runs; identical `pg_postmaster_start_time()`; ledger 2,000,000,000; 0 unmatched transfers, 0 orphan events, 0 duplicate pairs; witness markers pass |
| Writer during capture and fork | 0 failed transactions; longest no-commit gap 164 to 293 ms |
| Raw virtax SDK control | 5/5 ok, median 1.228 s (min 1.151 s, max 5.276 s); informational, not a gate |
| Warm-up and cold capture | One unmeasured warm-up capture and removal (987 ms) before run 1; first capture after a host restart or restore can take 4 to 5 s; two failed cold runs are kept in `evidence/` |

The five runs used one `m8i.xlarge` worker on AWS `ap-southeast-1` with EC2 nested virtualization and a synthetic 486 MiB fixture. Product forks ran back-to-back under load first, then the raw SDK control, then the matched baselines with load paused. Every run and failure is listed; nothing is averaged away. Point capture includes saving the guest memory layer to the pool and varies with memory state (0.42 to 0.96 s across measured product runs; one control run had a 4.58 s capture outlier). These are not bare-metal figures or a promise for other hardware or workloads.

**What is real and what is synthetic.** Every fork, disk copy, machine start, port, network, hibernate/wake and exec call in the product path goes to the real virtax cluster. The load generator writes real rows to Postgres, with `synchronous_commit=off` on the fixture primary. The fixture data is synthetic: 20,000 accounts, about 1.4M transfers and events, 486 MiB. The static showcase and the video are recorded snapshots, not a live hosted instance.

**Where to check:** [EVIDENCE.md](EVIDENCE.md), [evidence/latest.json](evidence/latest.json), [evidence/virtax-2026-12-24t02-13-06z.txt](evidence/virtax-2026-12-24t02-13-06z.txt), [docs/verification.md](docs/verification.md), [docs/security-review.md](docs/security-review.md), [docs/design-review.md](docs/design-review.md) and [docs/screenshots/](docs/screenshots/).

## Running

**Prerequisites:** Node.js 24.x, pnpm 11.x, git, `jq`, an AWS CLI profile with EC2/S3/IAM/SSM permissions and credits (the recorded run used `ap-southeast-1`), an SSH key at `~/.ssh/id_ed25519` (the public key is imported by `provision.sh`), and `curl`. The virtax cluster needs no license key for a hackathon entry.

**Install:**

```sh
git clone https://github.com/beyond-vibe/offshoot.git
cd offshoot
pnpm install
cp .env.example .env    # the AWS install script fills VIRTAX_API, VIRTAX_API_KEY and OFFSHOOT_PUBLIC_HOST
```

**Environment variables** (`.env.example` is committed; `.env` is gitignored):

| Variable | Meaning |
|---|---|
| `VIRTAX_API` | virtax control API host (`<control-eip>`, port 7400 plain gRPC, no scheme); written by `infra/aws/install-virtax.sh` |
| `VIRTAX_API_KEY` | virtax operator API key (0600 `.env`; from `infra/aws/.virtax-state/api-key`); written without printing |
| `OFFSHOOT_PUBLIC_HOST` | public host used to build DSNs and connect to Postgres ports (control Elastic IP) |
| `OFFSHOOT_HOST` / `OFFSHOOT_PORT` | controller bind; defaults `127.0.0.1` / `4310` (loopback only) |
| `OFFSHOOT_DATA_DIR` | local runtime state: `.offshoot/` SQLite, secrets and load stats (gitignored) |
| `OFFSHOOT_MAX_BRANCHES` | branch guard rail, default 6 |
| `OFFSHOOT_ALLOW_REMOTE` | set `1` only to bind a non-loopback address; there is no authentication and DSNs are exposed |
| `OFFSHOOT_PORT_RANGE` / `OFFSHOOT_PG_DB` / `OFFSHOOT_PG_USER` | virtax port range name, database `appdb`, user `postgres` |

**Bring up the cluster and primary** (about 8 to 10 minutes the first time; about $10/day while running, about $0.27/day stopped):

```sh
bash infra/aws/provision.sh        # VPC/default subnet, SG (operator IP), EIPs, S3 bucket, IAM role, two instances
bash infra/aws/install-virtax.sh   # installs virtax 0.1.19 (control+ingress+worker), vx, writes .env
pnpm setup:primary                 # creates Postgres 17 primary, data disk, writer port, seeds 1.4M rows (~475 MiB)
pnpm load --seconds 30             # optional invariant-preserving write load
pnpm start                         # controller + built SPA on http://127.0.0.1:4310
```

Pause, resume and teardown: `bash infra/aws/stop.sh`, `bash infra/aws/start.sh` (refreshes the operator-IP rule and ingress secondary address), `bash infra/aws/refresh-ip.sh` after your public IP changes, and `bash infra/aws/teardown.sh --yes --purge-bucket`. The AWS scripts are idempotent and tag resources with `offshoot=1`.

**Development and checks:**

```sh
pnpm typecheck        # tsc for server/shared/scripts and web
pnpm test             # 92 vitest tests (unit, fake-virtax orchestration, API, evidence, security)
pnpm build:web        # Vite production build served by the controller
pnpm check            # typecheck + test + web build
pnpm dev              # Vite dev server (5173, proxies /api) + tsx watch controller
pnpm deciding-test --runs 5   # 5 paired runs + control; updates evidence/latest.json and EVIDENCE.md (~3 min)
```

## Demo

- **Video:** [Watch the 2:17 demo video](https://beyond-vibe.github.io/offshoot/demo/). It is a screen recording of the live controller against the AWS cluster: fork under load, proof checks, risky migration, promotion and the Evidence page. The narration is synthetic (edge-tts) and subtitles are burned in.
- **Recorded result:** [EVIDENCE.md](EVIDENCE.md) and the Evidence page at `http://127.0.0.1:4310/evidence` render the latest run. Screenshots are in [docs/screenshots/](docs/screenshots/). The static showcase at https://beyond-vibe.github.io/offshoot/ is generated from the same evidence with `pnpm showcase:build`; it is a recorded snapshot, not a live demo.
- **Live local flow (about 60 seconds once the stack is up):** start `pnpm load --seconds 60` in one terminal and `pnpm start` in another, then open `http://127.0.0.1:4310/`. Click **Fork from primary**, watch the creating timer and the measured readout (1.5 to 2.5 s observed), then choose **Risky migration** (about 14k rows; 0.8 to 4.6 s observed on this fixture, under the 10 s console timeout) or **Branch-only table** and click **Run**. The result table appears and the writer's checks stay green. Try **Hibernate** / **Wake**, **Promote to writer** (then promote `primary` back), **Reset** and **Delete**.
- **What to try first:** open the Evidence page, then fork and run **Try a write** or **Branch-only table** on the branch. The paired transfer/event check stays green, the `Pre-capture marker present`, `Post-capture marker absent` and `Branch token stays on the branch` checks pass, and the writer's `Ledger total` stays unchanged.
- **Setup:** the AWS cluster and primary above. The controller has no login because it binds `127.0.0.1`. There is no permanently hosted live instance; the repo is self-contained and the recorded evidence is readable without running anything.

## Security and reliability

Offshoot is a single-operator tool. The controller binds `127.0.0.1` and has no authentication by design; do not expose it. It holds the virtax operator API key and the Postgres password in gitignored files (`.env` 0600, `.offshoot/secrets.json` 0600) and injects the password into the primary through a virtax secret store. Secrets are never logged, never written to events or evidence, and the static showcase contains none of them. `/api/state` exposes only endpoint metadata (host and port, never a password or DSN). The full DSN is returned on demand by `GET /api/machines/:id/dsn` (stable writer port for the verified writer, own port for a branch, 409 `writer-blocked` if writer state is blocked or ambiguous). The UI masks endpoints until **Copy DSN** is clicked, and if the clipboard is denied a dialog shows the DSN in a read-only selected input for manual copy.

The SQL console runs only on non-writer branches. It accepts one statement per request (up to 20 KB, 10 s timeout, 200-row response cap) and rejects transaction control, `COPY`, `ALTER SYSTEM` and database-level DDL. The writer and any branch with children are protected from delete and reset (409). A server-side branch limit and a single mutation lock prevent runaway forks. Evidence files are read only after a strict run-id check and path containment check. AWS access is limited by a security group that admits only the operator's current IP; resources are tagged `offshoot=1` and destroyed by `infra/aws/teardown.sh`.

Failure handling: forks persist each successful disk copy and journal every failed release in `pending_releases`. Promote preflights the old writer and target markers, persists its intent, re-points the stable writer port, verifies target readback and SQL marker identity, rolls back with verified old identity when an acknowledged switch or verification fails, and sets `writer_blocked` (fencing mutations and SQL, with a banner and **Reconcile** in the UI) if rollback also fails. Reconcile on boot retries pending releases, completes interrupted promotions and deletes, marks rows whose resources vanished, and never auto-deletes unknown resources. A cluster outage marks nothing failed. See [docs/security-review.md](docs/security-review.md) for the threat table, residual risks and test evidence, and [docs/verification.md](docs/verification.md) for the final verification.

## Limitations and roadmap

- **Repeated runs, ordering, warm-up and nested CPU.** Five paired runs (run 1 cold, runs 2 to 5 warm) on one `m8i.xlarge` EC2 instance with nested virtualization, not bare metal. All five forks ran back-to-back under live load first, then the raw SDK control, then the five matched baselines with load paused. The paired baseline therefore includes the few hundred transfers added by all five load runs, and no restore dirtied memory before a measured fork. Slowest run 2.23 s vs 16.88 s (7.6×); all runs 7.6 to 12.8×; click to writable 1.49 to 2.24 s. Absolute times vary with storage and memory state: virtax point capture saves the guest memory layer to the pool, and the first capture after a host restart or a restore can take 4 to 5 s. Two such cold runs failed the ready and speed gates during the recheck and are kept in `evidence/deciding-test-2026-12-24t01-50-51z.json` and `...01-55-33z.json`. The final script does one disclosed unmeasured warm-up capture and removal before run 1. Without that warm-up, expect the first fork after a restore or restart to be slower. Direct SDK control median 1.228 s vs slowest product fork 2.23 s: the controller adds continuity, witness and check work and is not claimed to be faster than the raw platform. The proof checks (no restart, invariant, isolation) are independent of timing.
- **Single worker.** The cluster has one worker, so live migration across workers is not demonstrated. Points and branches still fork on that worker and hibernate and wake.
- **Promotion lost-reply edge case.** Rollback verification covers acknowledged switch and verification failures and failed rollback (`writer_blocked`). If `port.point` applies the switch but its reply is lost, the current controller treats the switch as unacknowledged, skips rollback verification and clears the intent; routing in that case is unknown. A lost-reply test that verifies the old route or blocks mutations until reconcile is not yet implemented.
- **Postgres 17 only.** No data masking, no continuous replication or CDC, no automatic migration diffing or CI app. Branches are point-in-time snapshots and do not follow later writer changes.
- **Same password across branches**, and plain TCP to public Postgres ports (restricted by the security group).
- **Open virtax issues #1935 and #1936.** Layer accumulation can fill a small pool over long capture loops. After roughly 100 fork and capture operations during testing, the 100 GiB pool reached its 50 GiB reserve (48.7 GiB free), existing-disk writes stalled and a branch delete deadlocked until the hosts were restarted. The journaled pending release cleared on startup reconcile after the restart, and a fresh cluster used 2.9 GiB. The UI and API cap active branches at 6 and branches delete their origin point with them, but long-lived heavy capture loops need pool headroom or a fresh cluster.
- **Cleanup is journaled.** Every failed resource release is stored in `pending_releases`. The UI shows a cleanup banner with **Retry cleanup** (reconcile retries against live inventory and clears resources that are already gone), failed deletes keep their row until pending releases are cleared, and reset validates its origin point before touching the running branch. Unknown cluster resources that Offshoot never recorded are still not deleted by reconcile.
- **No hosted live demo.** Judges can read the evidence and reproduce on their own cluster; the static showcase and video are recorded snapshots.
- **Roadmap:** multi-worker fork and move; masked branches; branch expiry; CI and GitHub integration; multi-engine support; auth and multi-user teams; a tuned benchmark suite across more workers and hardware.

## Hackathon context

Offshoot was built for the **virtax Holiday Hackathon** (21 December 2026 to 2 January 2027). The event judges the technology: what an entry does with virtax, how hard the problem is, and how well it is built. The prizes are overall only ($10,000, $3,000 and $2,000); there are no partner prizes. Offshoot fits the brief's **"Apps on top: managed databases"** category. The full rules are at [virtax.dev/hackathon](https://virtax.dev/hackathon/).

- **What it does with virtax:** the branch's existence, isolation, lifecycle, promotion and no-restart property all come from virtax primitives. Removing points, disk copy and ports leaves the slow dump and restore baseline.
- **How hard the problem is:** consistency of a live-forked database under concurrent writes, proof of no restart (`pg_postmaster_start_time()`), point-in-time boundary, divergence witnessed by fixture markers, promotion with preflight, identity verification and compensation after acknowledged failures, cleanup and reconcile, all exercised through a real SDK against a real cluster.
- **How well it is built:** a typed TypeScript controller with a five-table SQLite state model (machines, events, settings, SQL runs, pending releases), a zod-validated HTTP API, a single mutation lock, failure compensation and writer-identity verification, 92 automated tests, an accessible UI, and a reproducible deciding test (`pnpm deciding-test`).

## Provenance

- **Built during the hackathon:** all application code in this repository (`server/`, `web/`, `shared/`, `scripts/`, `fixtures/`, `infra/aws/`) was written during the virtax Holiday Hackathon. The repository started empty. The older `scripts/spike/fork-postgres.ts` and `SPIKE.md` are from the same hackathon and are kept as de-risking evidence, not used at runtime.
- **Reused third-party software:** virtax 0.1.19 cluster, SDK, `vx` CLI and installer (SDK/CLI/API Apache-2.0; core used as a deployed hackathon cluster under its licence, not copied into this repo); the `docker.io/library/postgres:17` official image; open-source npm packages listed in `package.json` with their licences (Fastify MIT, React MIT, Vite MIT, pg MIT, zod MIT, Vitest MIT, Fontsource fonts SIL OFL, virtax SDK Apache-2.0); the Ubuntu 24.04 AWS AMI and AWS services (EC2, S3, IAM, SSM).
- **What is new here:** the Offshoot controller, orchestration, data model, API, web UI, fixture and load generator, deciding test, AWS provisioning scripts, identity and documentation.
- **AI tools used:** planning and architecture notes were prepared outside the repository. An AI coding agent (opencode) wrote the application code and ran the real-cluster tests and browser checks recorded here. The 2:17 demo video is a screen recording of the live controller and cluster with synthetic narration generated with edge-tts (a Microsoft neural TTS voice) and burned-in subtitles; no AI-generated images, music or animated content are part of the entry. Every claim in this README maps to a recorded run, a test or code.
- **Evidence provenance:** the recorded run's `commit` field is `bb03fda` because the recheck fixes (warm-up disclosure, parent-boundary fix, stale-check guard) were in the working tree when the run executed and were committed immediately after as `582a703`. Later commits changed docs, showcase, video and the public repo URL constant, not fork, check or promotion behavior.

## Licence

Apache-2.0 (`LICENSE`) for Offshoot's own code. virtax is used as a deployed cluster and SDK under its own licences (SDK/CLI/API Apache-2.0; core source-available under PolyForm Noncommercial with the Virtax Small Company Exception). Trademarks belong to their owners.
