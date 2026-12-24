# Wave 2 verification and freeze (T21)

> Historical snapshot before Wave 3 (T22a–T23). Final verification is in [docs/verification.md](verification.md).

Date: 2026-12-23 (UTC). HEAD before this commit: `e6659a8`. Runtime product revision tested by the release deciding test: `2dc75b2` (T17); commits `b2ad76e`, `9a201e7`, `e6659a8` and this one change only evidence/README/diagrams/review/verification documents, not server or web source.

## Checks run

| Check | Command | Result |
|---|---|---|
| Typecheck | `pnpm typecheck` | pass (server/shared/scripts + web) |
| Unit / API / security tests | `pnpm test` | 63 tests in 7 files pass |
| Production web build | `pnpm build:web` | pass (Vite 8, `web/dist`) |
| Full check | `pnpm check` | pass (typecheck + test + web build) |
| Relative Markdown links | `pnpm exec tsx scripts/check-links.ts` | 28 relative links in README, EVIDENCE, docs/*.md all resolve |
| Deciding test (release build) | `pnpm deciding-test` | PASS — run `2026-12-23t23-06-37z`: ready 1705 ms vs baseline 15217 ms (8.9×), 9/9 checks, 0 failed writer transactions, branch cleaned up |
| Git history | `git log --oneline` | 21+ small commits, one per task, T01–T20 in order |
| Working tree | `git status --short` | clean after this commit |
| Secret scan | password value from `.offshoot/secrets.json` and `VIRTAX_API_KEY` value from `.env` searched in all non-ignored files | only `.env` itself contains the key (gitignored, 0600); no hit in tracked/evidence/docs/web/server files |
| Gitignore | `git check-ignore` for `.env`, `.offshoot/secrets.json`, `.offshoot/aws-state.json`, `infra/aws/cluster.toml`, `infra/aws/.virtax-state/api-key` | all ignored |
| File modes | `stat -c %a` | `.env` 600, `.offshoot/secrets.json` 600, `.offshoot/aws-state.json` 600, `infra/aws/cluster.toml` 600, `infra/aws/.virtax-state/api-key` 600 |
| Cluster resources | `GET /api/state` before stop | one writer (`primary`), no branches, no busy operation, cluster reachable (build f4b34be023851dd2, 3 nodes, 1 worker) |
| AWS state | `bash infra/aws/stop.sh` | both instances stopped for the Gate 2.5 handoff (EBS + Elastic IPs only, ~$0.27/day); `bash infra/aws/start.sh` resumes |

## Evidence files present

- `EVIDENCE.md` (generated from `evidence/latest.json`)
- `evidence/latest.json`, `evidence/deciding-test-2026-12-23t23-06-37z.json`
- `evidence/virtax-2026-12-23t23-06-37z.txt` (vx outputs captured before cleanup)
- earlier hackathon evidence: `evidence/deciding-test-2026-12-23t22-48-34z.json`, `evidence/deciding-test-2026-12-23t22-51-08z.json`, `evidence/spike-fork.json`, `evidence/install-virtax.txt`
- `docs/screenshots/*.png` (6 browser captures), `docs/diagrams/*.{svg,png}` + `docs/diagrams/src/*.html`

## Local processes

The local controller and load generator used for browser verification were stopped before handoff. The AWS cluster is stopped (`stop.sh`) until Wave 3 resumes it.

## Not done in Wave 2 (by design)

Gate 2.5 product review (founder, best model, fresh session), Wave 3 improvements and recheck, static showcase build/publish, submission package, video decision, Gate 3A review and Gate 3.
