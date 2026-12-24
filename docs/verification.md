# Final verification (Wave 3, T23/T24)

Date: 2026-12-24 (UTC). Product code revision measured: T23 working tree (T22a–T22g + T23 recheck fixes), committed as `582a703`; the evidence file's `commit` field is `bb03fda` because the run started before the T23 commit. Later commits T24–T27 changed docs, showcase, video and the public repo URL constant, not fork/check/promotion behavior. The deciding evidence in `evidence/latest.json` is from `evidence/deciding-test-2026-12-24t02-13-06z.json`.

## Checks run

| Check | Command / method | Result |
|---|---|---|
| Typecheck | `pnpm typecheck` | pass (server/shared/scripts + web) |
| Unit / API / security / load tests | `pnpm test` | **92 tests in 9 files pass** |
| Production web build | `pnpm build:web` | pass (Vite 8) |
| Full check | `pnpm check` | pass |
| Repeated deciding test | `pnpm deciding-test --runs 5` | **5/5 runs PASS, 12/12 checks each** (run `2026-12-24t02-13-06z`): forks 1.47–2.23 s, click→writable 1.49–2.24 s, baselines 12.50–19.18 s, ratios 7.6–12.8× (slowest run 1: 2.23 s vs 16.88 s = 7.6×), 0 failed writer transactions, longest no-commit gap during capture 164–293 ms, disclosed unmeasured warm-up capture 987 ms. Direct SDK control 5/5 ok, median 1.228 s (min 1.151 s, max 5.276 s). |
| Failed attempts kept | `evidence/deciding-test-2026-12-24t01-50-51z.json`, `...01-55-33z.json` | Both failed only cold run 1 after a host restart/restore (capture 4.14/4.5 s; 5.12 s/3.2× and 4.78 s/3.6×); runs 2–5 passed. Disclosed in README/EVIDENCE/PRODUCT_REVIEW and mitigated by the disclosed warm-up capture. |
| Relative Markdown links | `pnpm exec tsx scripts/check-links.ts` | all relative links in README, EVIDENCE, docs resolve |
| Browser journeys (Playwright Chromium, fresh cluster) | 1440×1000 and 390×844 scripts | Restart-host continuity (provisioning `01:44:48Z`, measured `01:47:41Z`; fork 7/7 pass with `no-restart` expected=actual); hibernate/wake unchanged start; child of edited branch 7/7 pass; reset new machine/start/checks 7/7; delete clean; promote A→B→A with real pg marker/address identity via on-demand DSNs (stable port 31463 unchanged); two-sibling divergence witness under 8-writer load (`siblings 0 present / 1 checked`, parent absent) + paired Try a write stays green; checks-only abort → inline error, Retry focused, keyboard Enter restores and announces; clipboard copy writer/branch matches DSN, forced denial at 390 shows readonly selected dialog, closes with focus restored; pending banner + Retry cleanup; no horizontal overflow, no unexpected console errors. |
| Lifecycle / API / security tests | `pnpm test` | pending release journal (denied port release, persisted across reopen, reconcile clear+delete, missing origin point/reset preflight), writer identity (marker verification, acknowledged switch failure rollback, failed rollback → `writer_blocked` fencing, reconcile intent completion, setup rerun), witness tokens (pre/post/branch/sibling leak, reset token rotation, child of edited branch), paired rows/CTE, state/health/errors no secrets, DSN endpoint writer/own/blocked/ambiguous/no-port, network error text, load gap detector (injected 400 ms pause) and repeated-run failure aggregation. |
| Secret scan | password from `.offshoot/secrets.json` and `VIRTAX_API_KEY` from `.env` searched in non-ignored repo files and server log | no hit outside ignored `.env`/`.offshoot/`; API state/health/errors/events/DOM contain no password or DSN |
| Gitignore / file modes | `git check-ignore`, `stat -c %a` | `.env`, `.offshoot/`, `infra/aws/cluster.toml`, `infra/aws/.virtax-state/`, `*.pem` ignored; `.env`/secrets/aws-state/cluster.toml/api-key 0600 |
| AWS state | fresh cluster after T23 pool incident; `vx cluster totals` | 100 GiB pool used 2.9 GiB after fresh provision + seed; after host restart 3.1 GiB; cluster has one running `primary`, no branches, 0 pending releases |

## Evidence files present

- `EVIDENCE.md` (generated from `evidence/latest.json`)
- `evidence/latest.json`, `evidence/deciding-test-2026-12-24t02-13-06z.json`, `evidence/virtax-2026-12-24t02-13-06z.txt`
- Earlier / failed Wave 3 runs kept: `deciding-test-2026-12-24t{01-07-49,01-21-08,01-50-51,01-55-33,02-00-38}z.json`, failed-`2026-12-24t{01-50-51,01-55-33}z.{json,txt}`, matching `virtax-*.txt`
- `docs/diagrams/*.{svg,png}` re-exported from updated HTML sources (2.23 s slowest run, 16.88 s baseline, new ports)
- `docs/screenshots/*.png` final screens (workspace writer, branch, evidence with runs/control, mobile)

## Gate 3A review note (T28)

- Independent Gate 3A reviewer (fresh session, GPT-6.3 Astra) found one blocking claim: the promotion description overstated ordering and rollback verification for a lost `port.point` reply. Code review confirmed the edge case (`pointed` is set only after `await ops.pointPort(...)` resolves; a lost reply skips rollback verification and clears intent).
- Resolution (freeze-safe docs-only): narrowed public/submission claims to acknowledged switch/verification failures and disclosed the lost-reply edge case in README, docs/architecture.md, docs/security-review.md, docs/verification.md, showcase and KNOWN_ISSUES. No product code change.
- Evidence provenance clarified: `commit` field `bb03fda` is the HEAD at run start; T23 recheck fixes were in the working tree and committed immediately after as `582a703`.
- Not done: lost-reply promotion test (verifies old route or blocks mutations until reconcile) is not implemented; disclosed as a known limitation.

## Not done in T24 (by design)

Static showcase build/publish (T25), submission package (T26), rehearsal/access check/video (T27), Gate 3A independent review (manual), Gate 3 final sign-off. Video was generated on founder instruction 2026-12-24; nothing is submitted automatically.
