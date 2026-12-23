# Evidence — 2026-12-23t22-51-08z

**Result: PASS.** A running Postgres 17 database, under live write load, was forked into an isolated, writable branch on a real virtax cluster and answered SQL in **1.53 s** — while `pg_dump` + `pg_restore` of the same dataset took **15.11 s** (**9.9×** slower).

- **Run:** 2026-12-23t22-51-08z · finished 2026-12-23T22:51:38.852Z · commit `9e9235c`
- **Cluster:** virtax f4b34be023851dd2 on AWS ap-southeast-1 · worker m8i.xlarge (EC2 nested virtualization) · control — · host kernel —
- **Database:** Postgres 17.12 (Debian 17.12-1.pgdg13+1) on x86_64-pc-linux-gnu, comp · 20,000 accounts · 1,400,529 transfers · 1,400,529 events · 483.2 MiB
- **Load:** 8 concurrent writers · 291 committed · 0 failed · p50 167.1 ms · p95 209.3 ms
- **Files:** [JSON run](evidence/deciding-test-2026-12-23t22-51-08z.json) · [latest](evidence/latest.json) · [virtax resource dump](evidence/virtax-2026-12-23t22-51-08z.txt)

## Deciding test

**Question.** Can a running Postgres under live write load be forked into an isolated, consistent, writable branch ready for queries in about a second without restarting Postgres — and how does that compare with dump/restore?

**Baseline (load paused):** pg_dump -Fc + createdb + pg_restore + row-count check, inside the writer machine with write load paused; temporary database dropped. Measured wall time **15113 ms**.

**Fork (load running):** capture a virtax point of the running primary, copy its frozen boot and data disks (copy-on-write), create a branch machine from the point on the isolated `offshoot-branches` network, allocate a public port, wait for `SELECT 1`. Total **1528 ms** (capture 833 ms · copy 87 ms · start 289 ms · first SQL 291 ms).

| Result | Check | Expected | Observed |
|---|---|---|---|
| PASS | Ledger total holds | 2,000,000,000 | 2,000,000,000 |
| PASS | Transfers and events paired | 0 unmatched transfers | 0 unmatched |
| PASS | Postgres never restarted | 2026-12-23T22:42:41Z | 2026-12-23T22:42:41Z |
| PASS | Branch is point-in-time | <= writer max 1,400,820 | branch max 1,400,659 |
| PASS | Branch writes stay on the branch | branch_probe absent on writer | absent on writer |
| PASS | Branch ready in under 5 s | <= 5000 ms | 1528 ms |
| PASS | At least 5× faster than dump/restore | >= 5× baseline (15113 ms) | 9.9× |
| PASS | Writer had 0 failed transactions during capture + fork | 0 failed | 0 failed |
| PASS | Writes after capture are absent from the branch | branch max < writer max (writer 1400820) | branch max 1400659 |

**Negative case.** 2 s after the branch was ready, the branch's highest transfer id was **1,400,659** while the writer had reached **1,400,820**; `branch_probe` was absent on the writer. Point-in-time and isolation: PASS.

## Virtax resources (from the run)

| Kind | ID | Name | Phase |
|---|---|---|---|
| machine | `mch_73707173e086ec5ca973` | offshoot-b-4fce | running (branch) |
| point | `pnt_d764462b827658f1b3fd` | offshoot-b-4fce-from-1 | ready |
| disk | `dsk_35e7a733a7018bea7ef6` | branch boot (COW copy) |  |
| disk | `dsk_85855c6d3198ff0a13a5` | branch data (COW copy) |  |
| port | `prt_f717e7044409cdfe5c18` | 172.31.41.227:32316 | branch public port |
| network | `net_ebb0d1e15d61a381f7fa` | offshoot-branches |  |
| machine | `mch_10f5befb05f26af3b5e4` | offshoot-primary | running (writer) |
| port | `prt_bef634a4462ecb133595` | writer public port :30843 | stable writer port |

## Caveats

- One run each; the fork was measured under live load and the baseline afterwards with the write load paused, on the same primary machine and dataset (the few hundred load-window transfers are included in the baseline dump).
- The baseline restores into a temporary database on the same Postgres instance and drops it; the fork starts a second machine from a virtax point with memory.
- Worker runs on AWS m8i.xlarge with EC2 nested virtualization; timings are not bare-metal figures and are not a promise for other hardware.
- Fixture data is synthetic. The load generator sets synchronous_commit=off on the primary for the fixture so transactions reflect row changes rather than WAL fsync latency.
- Baseline dump size was 40.5 MiB.

## Reproduce

```sh
pnpm setup:primary
pnpm load --seconds 30     # or continuously, for the live UI
pnpm deciding-test
```
