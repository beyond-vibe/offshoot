# Architecture notes

Two diagrams carry the architecture; code and contracts are in `server/src/`, `shared/src/` and `web/src/`.

## 1. Live-fork sequence

Diagram: [diagrams/fork-sequence.svg](diagrams/fork-sequence.svg) · [PNG](diagrams/fork-sequence.png) · HTML source [diagrams/src/fork-sequence.html](diagrams/src/fork-sequence.html).

One fork of the writer (the deciding-test run, 1.71 s total):

1. **Capture** — the controller calls `machine.capture` on the running writer; virtax freezes the machine's memory and disks at one instant and keeps copying nothing (900 ms on the recorded run). The result is a point (`pnt_…`).
2. **Copy disks** — the point's frozen `boot` and `data` disks are copied copy-on-write in parallel (109 ms). The copies share storage until the branch writes.
3. **Start from point** — a branch machine is created from `image.point(point, {disk: bootCopy})` with the data copy mounted at `/var/lib/postgresql/data`, joined to the isolated `offshoot-branches` network; a public port is allocated (318 ms to `running`).
4. **First SQL** — the controller connects to the branch's own public port and runs `SELECT 1` (344 ms). Postgres resumed the processes it was running; `pg_postmaster_start_time()` is identical on writer and branch.

Why the diagram's middle lifeline is one column: from Offshoot's boundary there is one gRPC API (`virtax control :7400`); the control node coordinates the worker and the S3 pool. The product never talks to the worker directly.

## 2. Lineage and promotion

Diagram: [diagrams/lineage-promote.svg](diagrams/lineage-promote.svg) · [PNG](diagrams/lineage-promote.png) · HTML source [diagrams/src/lineage-promote.html](diagrams/src/lineage-promote.html).

- Every machine (the primary and every branch) has **its own public port** and its own network placement (`offshoot-primary` vs `offshoot-branches`).
- One **stable writer port** (settings `writer_port_id` / `writer_port`) always points at the current writer.
- **Promotion** is a three-step compensated operation (`server/src/virtax/branches.ts` `promoteBranch`):
  1. allocate a fresh port for the old writer and verify it answers SQL;
  2. `port.point(writerPort, branch)` to move the stable port;
  3. verify SQL through the stable writer port; on failure point the port back at the old writer, release the fresh port and leave the old writer in place.
  On success the row flags (`is_writer`, `writer_machine_id`) move to the promoted branch and the old writer keeps running as a branch on its new port.
- **Reset** deletes the branch machine, disks and its own port, keeps its stored origin point, and re-forks from that point into the same row.
- **Delete** removes the branch machine, its disks, its port and its origin point; never the writer and never a branch with children.
- **Hibernate / wake** frees the worker while keeping the machine id, port and memory on disk; allowed on non-writer branches only.

## 3. Components and boundaries

- `server/src/virtax/client.ts` — the only file that calls the virtax SDK (`VirtaxOps` interface + real implementation + retry for `disk-not-let-go`).
- `server/src/virtax/provision.ts` — idempotent primary setup: networks, secret store, Postgres image/data disk, machine, writer port, initial start time.
- `server/src/virtax/branches.ts` — fork, hibernate/wake, promote, reset, delete, reconcile, checks.
- `server/src/services/checks.ts` — SQL facts query, pg client (`waitReady`, `query`, `run`) and pure check builders (ledger total, 1:1 paired rows, no-restart, point-in-time, fixture divergence witness markers).
- `server/src/services/load.ts` — invariant-preserving write load + atomic `.offshoot/load-stats.json`.
- `server/src/services/evidence.ts` — validated evidence file access (`latest.json`, `deciding-test-<runId>.json`).
- `server/src/routes/*.ts` + `server/src/app.ts` — HTTP API, zod validation, error mapping, static SPA fallback.
- `shared/` — types, zod schemas, constants and SQL presets shared by server and web.
- `web/src/` — React SPA: workspace (rail + stage), SQL console, evidence page (tokens and rules in `docs/design-review.md`).
- `scripts/deciding-test.ts` — runs the protocol, writes evidence and EVIDENCE.md.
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
