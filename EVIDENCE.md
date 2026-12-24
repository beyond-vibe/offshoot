# Evidence — 2026-12-24t01-07-49z

**Result: PASS.** A running Postgres 17 database, under live write load, was forked into an isolated, writable branch on a real virtax cluster and answered SQL in **2.41 s** — while `pg_dump` + `pg_restore` of the same dataset took **16.05 s** (**6.7×** slower).

**Repeated runs.** 5 product runs (run 1 cold, runs 2–5 warm); **5/5 passed**. The headline below is the slowest run (run 3 of 5). Every run and every failed check is listed; nothing is averaged away.

- **Run:** 2026-12-24t01-07-49z · finished 2026-12-24T01:10:50.847Z · commit `1c8efdd`
- **Cluster:** virtax f4b34be023851dd2 on AWS ap-southeast-1 · worker m8i.xlarge (EC2 nested virtualization) · control m7i.large · host kernel 7.0.0-1021-aws
- **Database:** Postgres 17.12 · 20,000 accounts · 1,439,897 transfers · 1,439,897 events · 494.8 MiB
- **Load (headline run):** 8 concurrent writers · 269 committed · 0 failed · p50 211.7 ms · p95 235 ms
- **Files:** [JSON run](evidence/deciding-test-2026-12-24t01-07-49z.json) · [latest](evidence/latest.json) · [virtax resource dump](evidence/virtax-2026-12-24t01-07-49z.txt)

## Deciding test

**Question.** Can a running Postgres under live write load be forked into an isolated, consistent, writable branch ready for queries in about a second without restarting Postgres — and how does that compare with dump/restore?

### Runs

| Run | Condition | Ready ms | Baseline ms | Ratio | Failed tx | Longest gap during ms | Click→writable ms | Checks | Result |
|---|---|---|---|---|---|---|---|---|---|
| 1 | cold | 1775 | 17483 | 9.8× | 0 | 165 | 1790 | 12/12 | PASS |
| 2 | warm | 1816 | 16301 | 9× | 0 | 256 | 1825 | 12/12 | PASS |
| 3 | warm | 2408 | 16047 | 6.7× | 0 | 223 | 2423 | 12/12 | PASS |
| 4 | warm | 1636 | 20915 | 12.8× | 0 | 288 | 1650 | 12/12 | PASS |
| 5 | warm | 1484 | 22444 | 15.1× | 0 | 258 | 1503 | 12/12 | PASS |

**Baseline (load paused, headline run 3):** pg_dump -Fc + createdb + pg_restore + row-count check, inside the writer machine with write load paused; temporary database dropped. Measured wall time **16047 ms**.

**Fork (load running, headline run 3):** capture a virtax point of the running primary, copy its frozen boot and data disks (copy-on-write), create a branch machine from the point on the isolated `offshoot-branches` network, allocate a public port, wait for `SELECT 1`. Total **2408 ms** (capture 1435 ms · copy 103 ms · start 298 ms · first SQL 377 ms). Click-to-writable (fork.requested → fork.ready events): **2423 ms**.

**Continuity reference.** pg_postmaster_start_time() on the parent immediately before and after capture, and on the branch once it accepts SQL. Parent before 2026-12-23T23:29:01Z; after 2026-12-23T23:29:01Z; branch 2026-12-23T23:29:01Z — identical.

| Result | Check | Expected | Observed |
|---|---|---|---|
| PASS | Ledger total holds | 2,000,000,000 | 2,000,000,000 |
| PASS | Transfers and events paired 1:1 | 0 unmatched, 0 duplicates, equal counts | 0 unmatched transfers · 0 orphan events · 0 duplicate pairs |
| PASS | Postgres never restarted | 2026-12-23T23:29:01Z | 2026-12-23T23:29:01Z |
| PASS | Branch is point-in-time | <= writer max 1,440,679 | branch max 1,440,553 |
| PASS | Pre-capture marker present on branch | cd205bf3… present | present |
| PASS | Post-capture marker absent from branch | 266e88b5… absent | absent |
| PASS | Branch token stays on the branch | on branch; absent on parent and siblings | branch has token · parent absent · siblings 0 present / 0 checked |
| PASS | Parent and branch Postgres start times are identical | 2026-12-23T23:29:01Z before + after capture | before 2026-12-23T23:29:01Z · after 2026-12-23T23:29:01Z · branch 2026-12-23T23:29:01Z |
| PASS | Branch ready in under 5 s | <= 5000 ms | 2408 ms |
| PASS | Writer had 0 failed transactions during capture + fork | 0 failed | 0 failed |
| PASS | Writes after capture are absent from the branch | branch max < writer max (writer 1440679) | branch max 1440553 |
| PASS | At least 5× faster than dump/restore | >= 5× baseline (16047 ms) | 6.7× |

**Negative case (fixture divergence witnesses).** 2 s after the branch was ready, the branch's highest transfer id was **1,440,553** while the writer had reached **1,440,679**. The committed pre-capture marker was present on the branch, the post-capture marker was absent there, the unique branch token was absent on the writer and absent on running siblings. Point-in-time and isolation: PASS.

### Load phases during the headline fork

| Phase | Committed | Failed | p50 ms | p95 ms | Longest no-commit gap ms |
|---|---|---|---|---|---|
| before capture | 104 | 0 | 211.2 | 231.6 | 217 |
| capture → ready | 78 | 0 | 214.7 | 340.6 | 223 |
| ready → stop | 87 | 0 | 211.3 | 231.4 | 145 |

All failures in this run's load: none.

## Direct virtax SDK control (informational, not a gate)

5 raw SDK runs: min 1089 ms · median 1135 ms · max 4976 ms · failed 0.

| Run | Result | Total ms | Capture ms | Copy ms | Create ms | First SQL ms | Error |
|---|---|---|---|---|---|---|---|
| 1 | ok | 1185 | 496 | 95 | 231 | 363 |
| 2 | ok | 1135 | 410 | 94 | 263 | 368 |
| 3 | ok | 1089 | 361 | 126 | 239 | 363 |
| 4 | ok | 1102 | 420 | 99 | 224 | 359 |
| 5 | ok | 4976 | 4256 | 97 | 271 | 352 |

**Method.** Raw virtax SDK (connect): machine.capture(wait) -> two disk.copy(wait) -> image.point + machine.create -> port.allocate -> machine.until(running) -> pg SELECT 1; cleanup; bypasses controller state, events and witness markers; same primary, worker and port range as the product.

**Caveat.** Platform-only control, not a product run and not a gate. Control forks ran back-to-back in a dedicated 8-writer load session after the product forks and before the baselines, so they share the same warm point-capture state with no restore between runs. It separates virtax platform speed from the Offshoot controller layer; this is not a claim that the product is faster.

## Virtax resources (headline run)

| Kind | ID | Name | Phase |
|---|---|---|---|
| machine | `mch_1fd1e17049e3a0c3c1be` | offshoot-b-76aa | running (branch) |
| point | `pnt_987e3566d1ed85ef96c0` | offshoot-b-76aa-from-1 | ready |
| disk | `dsk_b7c74d67fd2cfee17db7` | branch boot (COW copy) |  |
| disk | `dsk_2f4fbcf434a77e413a9f` | branch data (COW copy) |  |
| port | `prt_b9c8b4bec6660b024b66` | 172.31.41.227:31385 | branch public port |
| network | `net_ebb0d1e15d61a381f7fa` | offshoot-branches |  |
| machine | `mch_10f5befb05f26af3b5e4` | offshoot-primary | running (writer) |
| port | `prt_bef634a4462ecb133595` | writer entry port :30843 | stable writer port |
| port | `prt_8f1f19b6472c8f072bf7` | writer own port :32176 |  |

## Caveats

- 5 product run(s) on the same primary and dataset under 8-writer load; run 1 is cold and later runs are warm. Headline fields are run 3 (slowest run). Overall PASS requires every run to pass; all runs and failures are listed and nothing is averaged away.
- Ordering: all product forks ran back-to-back under live load first, then the direct SDK control session, then the matched pg_dump -Fc + createdb + pg_restore + row-count baselines back-to-back with load paused. This keeps one run's baseline restore from dirtying the primary's memory before the next fork's point capture; every baseline includes the few hundred transfers added by all product load runs, and each fork is paired by index with its baseline on the same dataset and machine. Each baseline restores into a temporary database on the same Postgres instance and drops it; the fork starts a second machine from a virtax point with memory.
- Worker runs on AWS m8i.xlarge with EC2 nested virtualization; timings are not bare-metal figures and are not a promise for other hardware.
- Fixture data is synthetic. The load generator sets synchronous_commit=off on the fixture primary so transactions reflect row changes rather than WAL fsync latency.
- Direct SDK control (raw virtax SDK, bypassing the controller state, events and witness markers) ran in a dedicated 8-writer load session after the product forks and before the baselines; it is informational, not a gate.
- Baseline dump size: 41.5 MiB.

## Reproduce

```sh
pnpm setup:primary
pnpm load --seconds 30     # or continuously, for the live UI
pnpm deciding-test --runs 5
```
