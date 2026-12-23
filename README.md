# Offshoot

Offshoot forks a running Postgres database — memory, cache and disks — into an isolated, writable branch on your own virtax cluster, with no dump, no restore and no restart.

*Build in progress. Full README lands with the product.*

## Security and Reliability

Offshoot is a single-operator tool. The controller binds `127.0.0.1` and has no authentication by design; do not expose it. It holds the virtax operator API key and the Postgres password in gitignored files (`.env` 0600, `.offshoot/secrets.json` 0600) and injects the password into the primary through a virtax secret store. Secrets are never logged, never written to events or evidence, and the static showcase contains none of them.

The SQL console runs only on non-writer branches, accepts one statement per request (≤ 20 KB, 10 s timeout, 200-row response cap), and rejects transaction control, `COPY`, `ALTER SYSTEM` and database-level DDL. The writer and any branch with children are protected from delete/reset (409), and a server-side branch limit plus a single mutation lock prevent runaway forks. Evidence files are read only after a strict run-id check and path containment check. AWS access is limited by a security group that admits only the operator's current IP; resources are tagged `offshoot=1` and destroyed by `infra/aws/teardown.sh`.

Failure handling: forks compensate created resources and mark the row failed; promote allocates and verifies a new port for the old writer before re-pointing the stable writer port and compensates back if verification fails; reconcile on boot marks rows whose resources vanished and never auto-deletes unknown resources; a cluster outage marks nothing failed. See `docs/security-review.md` for the threat table, residual risks and test evidence.

Known limits: the same Postgres password is inherited by every branch; public branch ports use password auth over plain TCP inside the operator-IP allowlist (fine for synthetic fixture data, not for sensitive production data); cleanup after a mid-fork cluster failure is best-effort.
