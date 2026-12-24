# Architecture notes

Two diagrams carry the architecture; code and contracts are in `server/src/`, `shared/src/` and `web/src/`.

## 1. Live-fork sequence

Diagram: [diagrams/fork-sequence.svg](diagrams/fork-sequence.svg) · [PNG](diagrams/fork-sequence.png) · HTML source [diagrams/src/fork-sequence.html](diagrams/src/fork-sequence.html).

One fork of the writer (slowest run of the final 5-run deciding test, 2.23 s total; warm-up capture before run 1 disclosed in `EVIDENCE.md`):

1. **Continuity + capture** — the controller reads the parent's `pg_postmaster_start_time()`, commits a fixture pre-marker atomically with that read (one SQL statement), then calls `machine.capture` on the running writer; virtax freezes the machine's memory and disks at one instant and saves the memory layer to the pool (960 ms on the recorded run). The result is a point (`pnt_…`). After capture it re-reads the parent's start (mismatch = `parent-restarted-during-capture`), records the post-marker and the parent's max transfer id, then compares the branch at readiness against the pre-capture start.
2. **Copy disks** — the point's frozen `boot` and `data` disks are copied copy-on-write in parallel with `Promise.allSettled` (119 ms); each disk id is persisted on the row as soon as it exists so failure cleanup can release it. The copies share storage until the branch writes.
3. **Start from point** — a branch machine is created from `image.point(point, {disk: bootCopy})` with the data copy mounted at `/var/lib/postgresql/data`, joined to the isolated `offshoot-branches` network; a public port is allocated and the machine reaches `running` (327 ms).
4. **First SQL + witness** — the controller connects to the branch's own public port, runs `SELECT 1`, verifies continuity against the captured parent start and inserts the unique branch token in the same statement that reads the branch start (345 ms). Postgres resumed the processes it was running; `pg_postmaster_start_time()` is identical on parent (before/after capture) and branch. The recorded click→writable (request event→ready event) is 2.24 s; separately, the raw SDK control (no controller state/events/witness) median was 1.23 s in its own load session.

Why the diagram's middle lifeline is one column: from Offshoot's boundary there is one gRPC API (`virtax control :7400`); the control node coordinates the worker and the S3 pool. The product never talks to the worker directly.

## 2. Lineage and promotion

Diagram: [diagrams/lineage-promote.svg](diagrams/lineage-promote.svg) · [PNG](diagrams/lineage-promote.png) · HTML source [diagrams/src/lineage-promote.html](diagrams/src/lineage-promote.html).

- Every machine (the primary and every branch) has **its own public port** and its own network placement (`offshoot-primary` vs `offshoot-branches`); the UI shows the actual network name (a promoted writer shows `offshoot-branches`).
- One **stable writer port** (settings `writer_port_id` / `writer_port`) always points at the current writer and is the only endpoint returned by `GET /api/machines/:id/dsn` for the verified writer; a branch or demoted old writer gets its own-port DSN. `/api/state` exposes host/port metadata only.
- **Machine identity** — the controller sets a per-promotion marker through `ALTER SYSTEM SET offshoot.marker` + reload and verifies that SQL through a port reaches the same machine as the expected port target (`getPort(...).to.machineId`). Promotion before-state requires the stable port to target the recorded old writer and both ports to answer with the old writer's marker.
- **Promotion** is a verified, compensated operation (`server/src/virtax/branches.ts` `promoteBranch`):
  1. preflight the stable port target + old writer marker; set a unique marker on the target and verify it reads only through the target's own port; allocate a fresh port for the old writer and verify target + SQL marker; persist `promote_intent` with the fresh port and token;
  2. `port.point(writerPort, target)` and verify (a) control-plane readback targets the target machine and (b) SQL through the stable port answers with the target's marker;
  3. on an acknowledged failure after the switch (or a failed verification), point the port back at the old writer and verify readback + the old marker. Rollback success releases the fresh port, clears intent and leaves the old writer in place; rollback failure sets `writer_blocked` (mutations and SQL answer 409 until reconcile) and keeps the intent. Known limitation: if `port.point` applies the switch but its reply is lost, the current controller treats the switch as unacknowledged, skips rollback verification and clears the intent; routing in that case is unknown (not yet covered by a test);
  4. on success a single SQLite transaction (`commitPromotion`) moves old writer's fresh port, target `is_writer`, settings `writer_machine_id` and clears intent/block; the old writer's former own port is released through the journal.
  Reconcile/startup verifies the stable port target against the writer row, completes or clears a persisted intent when verifiable, and otherwise blocks with a reason. Setup rerun never rebases the writer back to `primary`.
- **Reset** validates its stored origin point (`getPoint` + ready) **before** touching the running branch; if the point is missing/not ready the branch stays usable. On release failure the row is marked failed `reset-release-pending` with surviving handles, not materialized on top.
- **Delete** removes the branch machine, its disks, its port and its origin point; never the writer and never a branch with children. Failed releases are journaled in `pending_releases`; the row is kept failed `delete-incomplete: N pending releases` until reconcile clears them and finalizes the delete.
- **Hibernate / wake** frees the worker while keeping the machine id, port and memory on disk; allowed on non-writer branches only.
- **Witness protocol** — for fixture databases with `offshoot_marker`, fork records pre (atomic with parent start read), post (after capture) and unique branch tokens; checks require pre present on branch, post absent, branch token only on the branch (absent on parent and running siblings). Legacy/no-table databases report `divergence-witness` FAIL “unproven — no witness recorded”.

## 3. Components and boundaries

- `server/src/virtax/client.ts` — the only file that calls the virtax SDK (`VirtaxOps` interface + real implementation + retry for `disk-not-let-go`).
- `server/src/virtax/provision.ts` — idempotent primary setup: networks, secret store, Postgres image/data disk, machine, writer port, initial start time.
- `server/src/virtax/branches.ts` — fork, hibernate/wake, promote, reset, delete, reconcile, checks.
- `server/src/services/checks.ts` — pooled pg client (`waitReady`, `query`, `run`, `readMaxTransferId`), facts query, machine marker helpers, witness marker SQL and pure check builders (ledger total, 1:1 paired rows, no-restart/continuity, point-in-time against parent boundary, fixture divergence witness markers).
- `server/src/services/load.ts` — invariant-preserving write load with timestamped commit/failure samples, phase summaries (longest no-commit gap, p50/p95) and atomic `.offshoot/load-stats.json`.
- `server/src/services/deciding-runs.ts` — pure repeated-run aggregation (overall pass requires all runs, every failed check reported).
- `server/src/services/evidence.ts` — validated evidence file access (`latest.json`, `deciding-test-<runId>.json`).
- `server/src/routes/*.ts` + `server/src/app.ts` — HTTP API, zod validation, error mapping, static SPA fallback.
- `shared/` — types, zod schemas, constants and SQL presets shared by server and web.
- `web/src/` — React SPA: workspace (rail + stage), SQL console, evidence page (tokens and rules in `docs/design-review.md`).
- `scripts/deciding-test.ts` — runs `--runs N` paired forks (disclosed unmeasured warm-up capture), matched baselines, write phases; writes evidence and EVIDENCE.md. `scripts/sdk-control.ts` runs the raw SDK control.
- `infra/aws/*.sh` — idempotent provisioning, install, start/stop, IP refresh and teardown for the AWS cluster.

## 4. Data flow summary

```
browser (127.0.0.1:4310)
   │ HTTP/JSON
controller (Fastify + node:sqlite + pg + virtax SDK)
   │ gRPC :7400                          │ SQL via public ports 30000–32767
virtax control ── worker (m8i.xlarge) ── ingress (m7i.large) ── Postgres machines
   │
S3 pool (point memory + disk layers)
```

The diagrams were drawn with the `diagram-design` skill's editorial approach, skinned to Offshoot's own tokens from `DESIGN.md` (paper `#F4F0E6`, ink `#141A17`, branch accent `#C4402A`, Archivo + IBM Plex Sans/Mono) rather than the skill's default palette.
