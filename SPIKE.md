# T04 spike — live Postgres fork on virtax (AWS m8i.xlarge nested)

Status: **PASS** (2026-12-23). Evidence: `evidence/spike-fork.json`.

## What ran
Ephemeral Spike script `scripts/spike/fork-postgres.ts` on the real cluster (virtax 0.1.19, AWS `us-east-1`, worker `m8i.xlarge` with EC2 nested virtualization, kernel `7.0.0-1021-aws`, DKMS host module loaded):

1. Created networks (primary + branch), secret store `POSTGRES_PASSWORD`, boot disk from `docker.io/library/postgres:17`, 10 GiB data disk, primary machine (2 cpus, 2 GiB; data block at `/var/lib/postgresql/data`; `PGDATA=/var/lib/postgresql/data/pgdata`), writer port.
2. Seeded a small ledger; ran 4 concurrent invariant-preserving writers; captured a point; copied both frozen disks; created a branch from `image.point(point, {disk: bootCopy})` with the data copy and a branch network; allocated a port; waited for SQL.
3. Checked `pg_postmaster_start_time()` equality, ledger invariant, point-in-time boundary, branch-probe isolation, 0 failed primary transactions; hibernated and woke the branch, confirmed data survived; cleaned everything up.

## Result (final clean run)
- capture 1307 ms · disk copy (both in parallel) 497 ms · create + running 1236 ms · port + first `SELECT 1` 1325 ms → **total 4365 ms** to a branch accepting queries (threshold ≤ 5000 ms; tuning planned: allocate port before `until running`, poll SQL in parallel with start wait).
- Checks: `postmaster_start_equal: true`, `invariant: true`, `primary_invariant: true`, `point_in_time: true`, `probe_absent_on_primary: true`, `probe_present_on_branch: true`, `primary_failures_zero: true`, `wake_preserved_table: true`.
- Load: 46 committed, 0 failed.

## Surprises / decisions confirmed
- **Data directory on a mounted ext4 disk:** the disk root contains `lost+found`, so the official `postgres:17` entrypoint's `initdb` refuses `PGDATA=/var/lib/postgresql/data`. Fix confirmed: mount the block at `/var/lib/postgresql/data` and set env `PGDATA=/var/lib/postgresql/data/pgdata` (entrypoint creates and owns the subdirectory). Apply to every provisioning path.
- `machine.capture(machine, {name, labels}, {wait:true})` returns `OciPoint` with `disks` keyed by block name (`boot`, `data`); frozen disk IDs are usable directly with `disk.copy`.
- `image.point(point, {disk: bootCopy})` returns the resume descriptor without copying again; branch machine created from it with a `data` block (`mountAt: "/var/lib/postgresql/data"`) and a new network; Postgres continued in memory (identical `pg_postmaster_start_time()`) and accepts connections on its new address.
- Labels (`labels: {offshoot: "spike"}`) work on networks, disks, machines, ports, secret stores, points.
- `PublicPort.address` is the ingress address (`172.31.3.121` private); from the operator host connect via the control Elastic IP (`OFFSHOOT_PUBLIC_HOST`) and the allocated port.
- `machine.until` takes `{signal}` (no timeout field); use `AbortSignal.timeout(...)`.
- `machine.hibernate(m, {wait:true})` / `machine.wake(m, {wait:true})` work on a branch; the same port serves again after wake and table data is preserved.
- Postgres official image defaults work: image command `docker-entrypoint.sh postgres`; env `POSTGRES_DB=appdb`, secret `POSTGRES_PASSWORD`, `whenItEnds: "restart-on-failure"`.
- Cleanup via `machine.remove(id, {disks:"all"})` removes boot + data disks; `port.release`, `point.remove`, `network.remove`, `secret.removeStore` all succeed after machines are gone.
- Host `pg` connects to the public port with `OFFSHOOT_PUBLIC_HOST:port`, user `postgres`, database `appdb`, no TLS (local demo; docs note tradeoff).

## Fallback
Not triggered. If a later step fails on M8i nested virtualization, options remain (founder approval): local Docker+QEMU nested Ubuntu 26.04 VM ($0), or narrow to crash-consistent disk-copy branch + fresh Postgres start (new thesis approval).

## Addendum: cluster moved to ap-southeast-1 (Singapore)

The first cluster in us-east-1/Ashburn measured ~250 ms RTT from the operator host (Da Nang, VN), making every SQL round trip ~250 ms and fork readiness slow. All AWS resources were torn down and the stack was reprovisioned in **ap-southeast-1 (Singapore, ~30 ms RTT)** with the same scripts (now `OFFSHOOT_AWS_REGION` default `ap-southeast-1`). Slug prices: m8i.xlarge $0.265/hr + m7i.large $0.126/hr = $0.391/hr ≈ $9.4/day compute, ~$9.8/day all-in; 10 days ≈ $98. Stop instances at Gate 2.5 handoff and tear down after evidence/video. Load in Singapore: 196 commits in 5.2 s, 0 failed, p50 205 ms (8 workers).
