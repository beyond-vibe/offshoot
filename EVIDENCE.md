# Evidence — 2026-12-23t23-06-37z

**Result: PASS.** A running Postgres 17 database, under live write load, was forked into an isolated, writable branch on a real virtax cluster and answered SQL in **1.71 s** — while `pg_dump` + `pg_restore` of the same dataset took **15.22 s** (**8.9×** slower).

- **Run:** 2026-12-23t23-06-37z · finished 2026-12-23T23:07:09.789Z · commit `2dc75b2`
- **Cluster:** virtax f4b34be023851dd2 on AWS ap-southeast-1 · worker m8i.xlarge (EC2 nested virtualization) · control m7i.large · host kernel 7.0.0-1021-aws
- **Database:** Postgres 17.12 · 20,000 accounts · 1,429,037 transfers · 1,429,037 events · 490.6 MiB
- **Load:** 8 concurrent writers · 241 committed · 0 failed · p50 210.8 ms · p95 235.7 ms
- **Files:** [JSON run](evidence/deciding-test-2026-12-23t23-06-37z.json) · [latest](evidence/latest.json) · [virtax resource dump](evidence/virtax-2026-12-23t23-06-37z.txt)

## Deciding test

**Question.** Can a running Postgres under live write load be forked into an isolated, consistent, writable branch ready for queries in about a second without restarting Postgres — and how does that compare with dump/restore?

**Baseline (load paused):** pg_dump -Fc + createdb + pg_restore + row-count check, inside the writer machine with write load paused; temporary database dropped. Measured wall time **15217 ms**.

**Fork (load running):** capture a virtax point of the running primary, copy its frozen boot and data disks (copy-on-write), create a branch machine from the point on the isolated `offshoot-branches` network, allocate a public port, wait for `SELECT 1`. Total **1705 ms** (capture 900 ms · copy 109 ms · start 318 ms · first SQL 344 ms).

| Result | Check | Expected | Observed |
|---|---|---|---|
| PASS | Ledger total holds | 2,000,000,000 | 2,000,000,000 |
| PASS | Transfers and events paired | 0 unmatched transfers | 0 unmatched |
| PASS | Postgres never restarted | 2026-12-23T22:42:41Z | 2026-12-23T22:42:41Z |
| PASS | Branch is point-in-time | <= writer max 1,429,327 | branch max 1,429,190 |
| PASS | Branch writes stay on the branch | branch_probe absent on writer | absent on writer |
| PASS | Branch ready in under 5 s | <= 5000 ms | 1705 ms |
| PASS | At least 5× faster than dump/restore | >= 5× baseline (15217 ms) | 8.9× |
| PASS | Writer had 0 failed transactions during capture + fork | 0 failed | 0 failed |
| PASS | Writes after capture are absent from the branch | branch max < writer max (writer 1429327) | branch max 1429190 |

**Negative case.** 2 s after the branch was ready, the branch's highest transfer id was **1,429,190** while the writer had reached **1,429,327**; `branch_probe` was absent on the writer. Point-in-time and isolation: PASS.

## Virtax resources (from the run)

| Kind | ID | Name | Phase |
|---|---|---|---|
| machine | `mch_1b69da3a377ba07a78e5` | offshoot-b-60de | running (branch) |
| point | `pnt_c1c60a4eea512bb78f7e` | offshoot-b-60de-from-1 | ready |
| disk | `dsk_b3c0f5b77a8032aaa978` | branch boot (COW copy) |  |
| disk | `dsk_67e20ee0b861e1181866` | branch data (COW copy) |  |
| port | `prt_8644ca667f59b8084dae` | 172.31.41.227:30932 | branch public port |
| network | `net_ebb0d1e15d61a381f7fa` | offshoot-branches |  |
| machine | `mch_10f5befb05f26af3b5e4` | offshoot-primary | running (writer) |
| port | `prt_02d3c43e20ebf2a6e65a` | writer public port :30897 | stable writer port |

## Caveats

- One run each; the fork was measured under live load and the baseline afterwards with the write load paused, on the same primary machine and dataset (the few hundred load-window transfers are included in the baseline dump).
- The baseline restores into a temporary database on the same Postgres instance and drops it; the fork starts a second machine from a virtax point with memory.
- Worker runs on AWS m8i.xlarge with EC2 nested virtualization; timings are not bare-metal figures and are not a promise for other hardware.
- Fixture data is synthetic. The load generator sets synchronous_commit=off on the primary for the fixture so transactions reflect row changes rather than WAL fsync latency.
- Baseline dump size was 41.2 MiB.

## Reproduce

```sh
pnpm setup:primary
pnpm load --seconds 30     # or continuously, for the live UI
pnpm deciding-test
```
