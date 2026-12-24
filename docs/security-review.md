# Security and reliability review — Offshoot

Scope: the Offshoot controller (`server/`), web UI (`web/`), CLIs (`server/src/cli/`, `scripts/deciding-test.ts`) and the AWS provisioning scripts (`infra/aws/`), as of the Wave 2 security pass (2026-12-23). This is an engineering review, not a third-party audit.

## Assets and trust boundary

| Asset | Where it lives | Who may see it |
|---|---|---|
| virtax operator API key | `.env` (0600, gitignored); installer state `infra/aws/.virtax-state/api-key` (0600, dir 0700, gitignored) | the controller process on the operator machine; never the browser or evidence |
| Postgres superuser password | virtax secret store `offshoot-pg` (write-only); operator copy `.offshoot/secrets.json` (0600, gitignored) | the controller CLI/process; injected into the primary via `SecretRef` and inherited by branches; never in logs, evidence or git |
| Postgres data (synthetic fixture only) | primary and branch machines on the AWS worker | public ports with password auth, restricted by the AWS security group to the operator's current IP |
| AWS account | operator's AWS CLI profile | provisioning scripts only; resources tagged `offshoot=1` |
| Evidence JSON | `evidence/` committed to the repo | public; contains resource IDs, timings, SQL text and aggregate totals, no DSNs/passwords/keys/account id |

Trust boundary: the operator's workstation and the AWS account. The controller binds `127.0.0.1:4310` and has **no authentication** — it is a single-operator local tool. The AWS security group only admits the operator's `/32` to SSH, the virtax API (7400) and public ports (30000–32767); the controller is never exposed publicly. The public showcase page is static and makes no API calls.

## Threats and mitigations

| Threat | Mitigation / status | Evidence |
|---|---|---|
| virtax API key leaks to browser, logs, evidence or git | Key is read from `.env` in the Node process only; API responses (`health`, `state`, errors) contain no key; errors are mapped to codes/messages; `.env` and installer state are gitignored (0600/0700); test asserts the key never appears in `/api/health` or `/api/state`; secret scan outside ignored files found no key | `server/src/config.ts`, `server/src/routes/state.ts`, `server/test/security.test.ts`, scan run 2026-12-23 |
| Postgres password leaks | Only in virtax secret store + `.offshoot/secrets.json` (0600); DSNs exist only in the local loopback `/api/state` response (operator UI copies on demand); DSN is masked in the rendered UI; no password in events, SQL run records, evidence or EVIDENCE.md; secret scan clean | `server/src/routes/state.ts`, `server/src/virtax/provision.ts`, `scripts/deciding-test.ts` |
| Controller reached from another machine | Binds `127.0.0.1` by default; `loadConfig` throws for any non-loopback `OFFSHOOT_HOST` unless `OFFSHOOT_ALLOW_REMOTE=1`; when opted in it logs a loud warning that there is no authentication and DSNs are exposed; README says not to expose it | `server/src/config.ts`, `server/src/index.ts`, `server/test/security.test.ts` |
| Destructive SQL against the writer | SQL endpoint rejects the writer (403 `read-only-primary`) and the UI never offers a console on the writer; console runs on the branch's own port only | `server/src/routes/machines.ts`, `server/test/security.test.ts` |
| SQL console abuse (multi-statement, transaction control, COPY PROGRAM, ALTER SYSTEM, DROP/CREATE DATABASE) | One statement per request, trailing `;` stripped, inner `;` rejected; leading transaction control / COPY / ALTER SYSTEM / CREATE|DROP DATABASE rejected; 20 KB request limit via zod; 10 s statement timeout; 200-row response cap with full `rowCount` shown | `server/src/routes/machines.ts`, `shared/src/schemas.ts`, `server/test/security.test.ts` |
| Postgres error messages leak stack traces | SQL errors are returned as `{code:"sql-error", message}` only; no stack/detail field; 5xx handler returns `"internal error"` and logs only the code | `server/src/app.ts`, `server/test/security.test.ts` |
| Evidence path traversal / serving arbitrary files | `runId` must match `^[a-z0-9][a-z0-9-]{0,80}$`; resolved path must stay under `evidence/`; file content must be a valid evidence object with matching `runId`; malformed `latest.json` yields a clean 500 `bad-evidence` and does not crash `/api/state` | `server/src/services/evidence.ts`, `server/test/evidence.test.ts`, `server/test/security.test.ts` |
| Misleading PASS from checks | `runChecks` refuses when not seeded / not running / primary start missing; `buildChecks` truth table tested for wrong totals, orphan transfers/events, duplicate event pairs, restart mismatch, missing writer facts, branch ahead of writer, witness markers leaking to parent/siblings; writer-only checks omit branch-only criteria | `server/src/services/checks.ts`, `server/test/security.test.ts`, `server/test/lifecycle.test.ts` |
| Writer protected from destructive lifecycle actions | Hibernate/reset/delete/promote-again on the writer return 409; UI hides/disables those actions for the writer; promote re-points only after the old writer has a new verified port and compensates back on failure | `server/src/virtax/branches.ts`, `server/test/lifecycle.test.ts`, `server/test/security.test.ts` |
| Deleting/resetting a branch with children | Both rejected with 409 `has-children`, listing children; UI disables with reason | `server/src/virtax/branches.ts`, `server/test/lifecycle.test.ts` |
| Fork loop exhausts worker memory | Server-side limit `OFFSHOOT_MAX_BRANCHES` (default 6, capped at 6) checked before starting; 409 `branch-limit`; mutex rejects concurrent mutations; UI disables CTA with reason | `server/src/virtax/branches.ts`, `server/src/mutex.ts`, `server/test/security.test.ts` |
| Orphan resources/cost leak in AWS or virtax | Every created resource is recorded on the row and compensated on failure; `reconcile` on boot and via API marks missing resources failed without auto-deleting; `infra/aws/teardown.sh` lists/removes all tagged AWS resources; stop/start scripts for idle time; credit cap at $120 asks the founder | `server/src/virtax/*.ts`, `infra/aws/*.sh` |
| Transient cluster failure during reconcile mislabels rows | A failed cluster list throws; reconcile marks nothing; test covers this | `server/src/virtax/branches.ts`, `server/test/security.test.ts` |
| AWS SSH host-key reuse after EIP reprovision | Provisioning/install scripts reset known_hosts entries for the throwaway EIPs before connecting; start.sh ignores stale host key for the temporary hosts | `infra/aws/provision.sh`, `infra/aws/install-virtax.sh`, `infra/aws/start.sh` |
| Secrets committed to git | `.gitignore` covers `.env`, `.offshoot/`, `.virtax-state/`, `infra/aws/.virtax-state/`, `infra/aws/cluster.toml`, `infra/aws/bin/`, `*.pem`; `git check-ignore` verified each; secret scan outside ignored files found zero hits | repository, scan 2026-12-23 |
| Static showcase leaking internals or secrets | Built only from `evidence/latest.json` (no keys/passwords/account id); no live API calls or fake controls; internal reviews excluded | `scripts/build-showcase.ts` (Wave 3), `evidence/latest.json` |

## Residual risks (accepted or disclosed in the README)

- **No authentication on the controller.** Safe only while bound to loopback. `OFFSHOOT_ALLOW_REMOTE=1` is explicitly dangerous.
- **Public Postgres ports use password auth over plain TCP** inside the security-group allowlist. Acceptable for a synthetic fixture and short-lived hackathon cluster; not a production pattern (add TLS or a tunnel before real data).
- **The same Postgres password is inherited by every branch** through the point. Rotating it per branch is out of scope.
- **Cleanup failures are best-effort.** If `removeMachine`/`releasePort` fails after a fork error, resources can be orphaned; `reconcile` marks the row failed but does not delete unknown resources. Operator can remove leftovers with `vx` (README documents names prefixed `offshoot-`).
- **SQL result buffering.** A very large SELECT on a branch can buffer many rows in controller memory before the 200-row response cap; a 10 s statement timeout bounds it. Only branches (never the writer) accept console SQL.
- **Operator workstation compromise** exposes `.env` and `.offshoot/secrets.json`. File modes are 0600 and both directories are gitignored.
- **Local debug hook** `OFFSHOOT_DEBUG_KEEP=1` intentionally skips primary-setup cleanup and prints resource IDs/port (no secrets) for diagnosis.

## Testing evidence (run 2026-12-23)

- `pnpm test` — 63 tests across shared, state, branches, lifecycle, routes, evidence and security suites (final count may grow; see `TASKS.md`).
- `server/test/security.test.ts` covers: API key never in responses; non-loopback bind guard; SQL writer block, statement/forbidden-SQL rejection, size limit; no stack leak on SQL error; writer lifecycle guards; branch-limit guard; reconcile keeps state on cluster failure; evidence traversal/malformed latest; secrets file mode 0600.
- Secret scan: no `.offshoot/secrets.json` password or `VIRTAX_API_KEY` value in any non-ignored file; `.env` and `.offshoot/` only.
- `.gitignore` verified with `git check-ignore` for `.env`, `.offshoot/secrets.json`, `.offshoot/aws-state.json`, `infra/aws/cluster.toml`, `infra/aws/.virtax-state/api-key`.
- File modes: `.env` 600, `.offshoot/secrets.json` 600, `.offshoot/aws-state.json` 600, `infra/aws/cluster.toml` 600, `infra/aws/.virtax-state/api-key` 600.
