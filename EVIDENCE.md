# Evidence — 2026-12-24t00-15-35z

**Result: PASS.** A running Postgres 17 database, under live write load, was forked into an isolated, writable branch on a real virtax cluster and answered SQL in **3.08 s** — while `pg_dump` + `pg_restore` of the same dataset took **16.97 s** (**5.5×** slower).

- **Run:** 2026-12-24t00-15-35z · finished 2026-12-24T00:16:15.921Z · commit `8ad6b7d`
- **Cluster:** virtax f4b34be023851dd2 on AWS ap-southeast-1 · worker m8i.xlarge (EC2 nested virtualization) · control m7i.large · host kernel 7.0.0-1021-aws
- **Database:** Postgres 17.12 · 20,000 accounts · 1,436,047 transfers · 1,436,047 events · 493.3 MiB
- **Load:** 8 concurrent writers · 246 committed · 0 failed · p50 219 ms · p95 504.6 ms
- **Files:** [JSON run](evidence/deciding-test-2026-12-24t00-15-35z.json) · [latest](evidence/latest.json) · [virtax resource dump](evidence/virtax-2026-12-24t00-15-35z.txt)

## Deciding test

**Question.** Can a running Postgres under live write load be forked into an isolated, consistent, writable branch ready for queries in about a second without restarting Postgres — and how does that compare with dump/restore?

**Baseline (load paused):** pg_dump -Fc + createdb + pg_restore + row-count check, inside the writer machine with write load paused; temporary database dropped. Measured wall time **16974 ms**.

**Fork (load running):** capture a virtax point of the running primary, copy its frozen boot and data disks (copy-on-write), create a branch machine from the point on the isolated `offshoot-branches` network, allocate a public port, wait for `SELECT 1`. Total **3077 ms** (capture 1159 ms · copy 119 ms · start 679 ms · first SQL 753 ms).

**Continuity reference:** `pg_postmaster_start_time()` on the parent immediately before capture (2026-12-23T23:29:01Z) and after capture (2026-12-23T23:29:01Z), compared with the branch at readiness (2026-12-23T23:29:01Z) — identical. pg_postmaster_start_time() on the parent immediately before and after capture, and on the branch once it accepts SQL.

| Result | Check | Expected | Observed |
|---|---|---|---|
| PASS | Ledger total holds | 2,000,000,000 | 2,000,000,000 |
| PASS | Transfers and events paired 1:1 | 0 unmatched, 0 duplicates, equal counts | 0 unmatched transfers · 0 orphan events · 0 duplicate pairs |
| PASS | Postgres never restarted | 2026-12-23T23:29:01Z | 2026-12-23T23:29:01Z |
| PASS | Branch is point-in-time | <= writer max 1,436,304 | branch max 1,436,170 |
| PASS | Pre-capture marker present on branch | e12186e5… present | present |
| PASS | Post-capture marker absent from branch | 3d9e9675… absent | absent |
| PASS | Branch token stays on the branch | on branch; absent on parent and siblings | branch has token · parent absent · siblings 0 present / 0 checked |
| PASS | Parent and branch Postgres start times are identical | 2026-12-23T23:29:01Z before + after capture | before 2026-12-23T23:29:01Z · after 2026-12-23T23:29:01Z · branch 2026-12-23T23:29:01Z |
| PASS | Branch ready in under 5 s | <= 5000 ms | 3077 ms |
| PASS | At least 5× faster than dump/restore | >= 5× baseline (16974 ms) | 5.5× |
| PASS | Writer had 0 failed transactions during capture + fork | 0 failed | 0 failed |
| PASS | Writes after capture are absent from the branch | branch max < writer max (writer 1436304) | branch max 1436170 |

**Negative case (fixture divergence witnesses).** 2 s after the branch was ready, the branch's highest transfer id was **1,436,170** while the writer had reached **1,436,304**. The committed pre-capture marker was present on the branch, the post-capture marker was absent there, the unique branch token was absent on the writer and absent on running siblings. Point-in-time and isolation: PASS.

## Virtax resources (from the run)

| Kind | ID | Name | Phase |
|---|---|---|---|
| machine | `mch_cb7c3b0287f799fcb334` | offshoot-b-514a | running (branch) |
| point | `pnt_45bb31973bdacc56d999` | offshoot-b-514a-from-1 | ready |
| disk | `dsk_74e6047423d6884eade4` | branch boot (COW copy) |  |
| disk | `dsk_f9dfcb0205a350b6f867` | branch data (COW copy) |  |
| port | `prt_e868f020634e5c41b75e` | 172.31.41.227:30871 | branch public port |
| network | `net_ebb0d1e15d61a381f7fa` | offshoot-branches |  |
| machine | `mch_10f5befb05f26af3b5e4` | offshoot-primary | running (writer) |
| port | `prt_bef634a4462ecb133595` | writer entry port :30843 | stable writer port |
| port | `prt_8f1f19b6472c8f072bf7` | writer own port :32176 |  |

## Caveats

- One run each; the fork was measured under live load and the baseline afterwards with the write load paused, on the same primary machine and dataset (the few hundred load-window transfers are included in the baseline dump).
- The baseline restores into a temporary database on the same Postgres instance and drops it; the fork starts a second machine from a virtax point with memory.
- Worker runs on AWS m8i.xlarge with EC2 nested virtualization; timings are not bare-metal figures and are not a promise for other hardware.
- Fixture data is synthetic. The load generator sets synchronous_commit=off on the primary for the fixture so transactions reflect row changes rather than WAL fsync latency.
- Baseline dump size was 41.4 MiB.

## Reproduce

```sh
pnpm setup:primary
pnpm load --seconds 30     # or continuously, for the live UI
pnpm deciding-test
```
