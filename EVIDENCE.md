# Evidence — 2026-12-24t02-13-06z

**Result: PASS.** A running Postgres 17 database, under live write load, was forked into an isolated, writable branch on a real virtax cluster and answered SQL in **2.23 s** — while `pg_dump` + `pg_restore` of the same dataset took **16.88 s** (**7.6×** slower).

**Repeated runs.** 5 product runs (run 1 cold, runs 2–5 warm); **5/5 passed**. The headline below is the slowest run (run 1 of 5). Every run and every failed check is listed; nothing is averaged away.

- **Run:** 2026-12-24t02-13-06z · finished 2026-12-24T02:15:58.313Z · commit `bb03fda`
- **Provenance note:** `commit` is the HEAD at run start (`bb03fda`); the T23 recheck fixes (warm-up disclosure, parent-boundary fix, stale-check guard) were in the working tree during the run and were committed immediately after as `582a703`. Later commits T24–T27 changed docs, showcase, video and the public repo URL constant, not fork/check/promotion behavior.
- **Cluster:** virtax f4b34be023851dd2 on AWS ap-southeast-1 · worker m8i.xlarge (EC2 nested virtualization) · control m7i.large · host kernel 7.0.0-1021-aws
- **Database:** Postgres 17.12 · 20,000 accounts · 1,407,702 transfers · 1,407,702 events · 486.2 MiB
- **Load (headline run):** 8 concurrent writers · 263 committed · 0 failed · p50 213.5 ms · p95 242.8 ms
- **Files:** [JSON run](evidence/deciding-test-2026-12-24t02-13-06z.json) · [latest](evidence/latest.json) · [virtax resource dump](evidence/virtax-2026-12-24t02-13-06z.txt)

## Deciding test

**Question.** Can a running Postgres under live write load be forked into an isolated, consistent, writable branch ready for queries in about a second without restarting Postgres — and how does that compare with dump/restore?

### Runs

| Run | Condition | Ready ms | Baseline ms | Ratio | Failed tx | Longest gap during ms | Click→writable ms | Checks | Result |
|---|---|---|---|---|---|---|---|---|---|
| 1 | cold | 2227 | 16879 | 7.6× | 0 | 252 | 2242 | 12/12 | PASS |
| 2 | warm | 1468 | 18861 | 12.8× | 0 | 164 | 1486 | 12/12 | PASS |
| 3 | warm | 1599 | 19183 | 12× | 0 | 280 | 1610 | 12/12 | PASS |
| 4 | warm | 1543 | 12495 | 8.1× | 0 | 192 | 1562 | 12/12 | PASS |
| 5 | warm | 1606 | 15431 | 9.6× | 0 | 293 | 1618 | 12/12 | PASS |

**Warm-up (unmeasured):** one point capture + removal before run 1 took **987 ms**; one unmeasured point capture and removal before run 1; resets virtax's accumulated memory layer so measured runs are not dominated by the one-time first-capture cost.

**Baseline (load paused, headline run 1):** pg_dump -Fc + createdb + pg_restore + row-count check, inside the writer machine with write load paused; temporary database dropped. Measured wall time **16879 ms**.

**Fork (load running, headline run 1):** capture a virtax point of the running primary, copy its frozen boot and data disks (copy-on-write), create a branch machine from the point on the isolated `offshoot-branches` network, allocate a public port, wait for `SELECT 1`. Total **2227 ms** (capture 960 ms · copy 119 ms · start 327 ms · first SQL 345 ms). Click-to-writable (fork.requested → fork.ready events): **2242 ms**.

**Continuity reference.** pg_postmaster_start_time() on the parent immediately before and after capture, and on the branch once it accepts SQL. Parent before 2026-12-24T01:47:41Z; after 2026-12-24T01:47:41Z; branch 2026-12-24T01:47:41Z — identical.

| Result | Check | Expected | Observed |
|---|---|---|---|
| PASS | Ledger total holds | 2,000,000,000 | 2,000,000,000 |
| PASS | Transfers and events paired 1:1 | 0 unmatched, 0 duplicates, equal counts | 0 unmatched transfers · 0 orphan events · 0 duplicate pairs |
| PASS | Postgres never restarted | 2026-12-24T01:47:41Z | 2026-12-24T01:47:41Z |
| PASS | Branch is point-in-time | <= parent max 1,407,873 | branch max 1,407,855 |
| PASS | Pre-capture marker present on branch | 44bef9a8… present | present |
| PASS | Post-capture marker absent from branch | 7ee4e2cc… absent | absent |
| PASS | Branch token stays on the branch | on branch; absent on parent and siblings | branch has token · parent absent · siblings 0 present / 0 checked |
| PASS | Parent and branch Postgres start times are identical | 2026-12-24T01:47:41Z before + after capture | before 2026-12-24T01:47:41Z · after 2026-12-24T01:47:41Z · branch 2026-12-24T01:47:41Z |
| PASS | Branch ready in under 5 s | <= 5000 ms | 2227 ms |
| PASS | Writer had 0 failed transactions during capture + fork | 0 failed | 0 failed |
| PASS | Writes after capture are absent from the branch | branch max < writer max (writer 1407990) | branch max 1407855 |
| PASS | At least 5× faster than dump/restore | >= 5× baseline (16879 ms) | 7.6× |

**Negative case (fixture divergence witnesses).** 2 s after the branch was ready, the branch's highest transfer id was **1,407,855** while the writer had reached **1,407,990**. The committed pre-capture marker was present on the branch, the post-capture marker was absent there, the unique branch token was absent on the writer and absent on running siblings. Point-in-time and isolation: PASS.

### Load phases during the headline fork

| Phase | Committed | Failed | p50 ms | p95 ms | Longest no-commit gap ms |
|---|---|---|---|---|---|
| before capture | 112 | 0 | 213.5 | 226.6 | 209 |
| capture → ready | 64 | 0 | 222.2 | 265.7 | 252 |
| ready → stop | 87 | 0 | 212.6 | 230.4 | 136 |

All failures in this run's load: none.

## Direct virtax SDK control (informational, not a gate)

5 raw SDK runs: min 1151 ms · median 1228 ms · max 5276 ms · failed 0.

| Run | Result | Total ms | Capture ms | Copy ms | Create ms | First SQL ms | Error |
|---|---|---|---|---|---|---|---|
| 1 | ok | 1209 | 510 | 103 | 239 | 357 |
| 2 | ok | 1228 | 532 | 101 | 236 | 359 |
| 3 | ok | 5276 | 4582 | 102 | 238 | 353 |
| 4 | ok | 1151 | 401 | 96 | 285 | 369 |
| 5 | ok | 1233 | 540 | 95 | 239 | 359 |

**Method.** Raw virtax SDK (connect): machine.capture(wait) -> two disk.copy(wait) -> image.point + machine.create -> port.allocate -> machine.until(running) -> pg SELECT 1; cleanup; bypasses controller state, events and witness markers; same primary, worker and port range as the product.

**Caveat.** Platform-only control, not a product run and not a gate. Control forks ran back-to-back in a dedicated 8-writer load session after the product forks and before the baselines, so they share the same warm point-capture state with no restore between runs. It separates virtax platform speed from the Offshoot controller layer; this is not a claim that the product is faster.

## Virtax resources (headline run)

| Kind | ID | Name | Phase |
|---|---|---|---|
| machine | `mch_d004df61337190f0f44a` | offshoot-b-10a8 | running (branch) |
| point | `pnt_384a0dc68f6a34e90382` | offshoot-b-10a8-from-1 | ready |
| disk | `dsk_60d85107ff86e9b575d0` | branch boot (COW copy) |  |
| disk | `dsk_ef81df5ccfb2629946a5` | branch data (COW copy) |  |
| port | `prt_34c1ccfc4c0cb029bf2b` | 172.31.42.204:31338 | branch public port |
| network | `net_cfbaf1aa657bd2c93ef8` | offshoot-branches |  |
| machine | `mch_42906019173dc21dd9d4` | offshoot-primary | running (writer) |
| port | `prt_192343f7b0d8abaec55c` | writer entry port :31463 | stable writer port |
| port | `prt_fb1dbfd23749b4835051` | writer own port :32014 |  |

## Caveats

- 5 product run(s) on the same primary and dataset under 8-writer load; run 1 is cold and later runs are warm. Headline fields are run 1 (slowest run). Overall PASS requires every run to pass; all runs and failures are listed and nothing is averaged away.
- Ordering: all product forks ran back-to-back under live load first, then the direct SDK control session, then the matched pg_dump -Fc + createdb + pg_restore + row-count baselines back-to-back with load paused. This keeps one run's baseline restore from dirtying the primary's memory before the next fork's point capture; every baseline includes the few hundred transfers added by all product load runs, and each fork is paired by index with its baseline on the same dataset and machine. Each baseline restores into a temporary database on the same Postgres instance and drops it; the fork starts a second machine from a virtax point with memory.
- Worker runs on AWS m8i.xlarge with EC2 nested virtualization; timings are not bare-metal figures and are not a promise for other hardware.
- Fixture data is synthetic. The load generator sets synchronous_commit=off on the fixture primary so transactions reflect row changes rather than WAL fsync latency.
- Direct SDK control (raw virtax SDK, bypassing the controller state, events and witness markers) ran in a dedicated 8-writer load session after the product forks and before the baselines; it is informational, not a gate.
- Before run 1 the script performs one unmeasured point capture and removes it (see warm-up); this resets virtax's accumulated memory layer so the measured runs exclude the one-time first-capture cost after a restore or host restart. Without that warm-up, a first fork can take 4-5 s and miss the ready/speed gates (observed during T23 recheck; see PRODUCT_REVIEW).
- Baseline dump size: 40.7 MiB.

## Reproduce

```sh
pnpm setup:primary
pnpm load --seconds 30     # or continuously, for the live UI
pnpm deciding-test --runs 5
```
