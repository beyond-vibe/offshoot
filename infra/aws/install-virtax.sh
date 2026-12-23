#!/usr/bin/env bash
# Install virtax on the provisioned AWS instances, install vx, and write .env without printing secrets.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
HERE="$ROOT/infra/aws"
STATE="$ROOT/.offshoot/aws-state.json"
CLUSTER="$HERE/cluster.toml"
BIN="$ROOT/.offshoot/bin"
mkdir -p "$BIN" "$ROOT/evidence"

log() { printf '[install-virtax] %s\n' "$*" >&2; }
die() { printf '[install-virtax] ERROR: %s\n' "$*" >&2; exit 1; }
[[ -f "$STATE" ]] || die "missing $STATE; run provision.sh first"
[[ -f "$CLUSTER" ]] || die "missing $CLUSTER; run provision.sh first"

# --- virtax-install binary (Linux x86-64) ---
if [[ ! -x "$BIN/virtax-install" ]]; then
  log "downloading virtax-install"
  (cd "$BIN" && curl -fsSLO https://storage.googleapis.com/virtax-releases/latest/virtax-install-linux-x86_64 \
    && curl -fsSLO https://storage.googleapis.com/virtax-releases/latest/SHA256SUMS \
    && grep ' virtax-install-linux-x86_64$' SHA256SUMS | sha256sum -c - \
    && chmod +x virtax-install-linux-x86_64 && mv virtax-install-linux-x86_64 virtax-install)
fi

# Trust the throwaway hosts' SSH keys for the installer (EIPs are reused across reprovisions).
read -r KEY CONTROL_IP WORKER_IP < <(python3 -c 'import json,sys;s=json.load(open(sys.argv[1]));print(s["sshKey"], s["control"]["publicIp"], s["worker"]["publicIp"])' "$STATE")
for name in "$CONTROL_IP" "$WORKER_IP"; do
  ssh-keygen -R "$name" >/dev/null 2>&1 || true
  for i in 1 2 3 4 5 6 7 8 9 10; do
    if ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile="$HOME/.ssh/known_hosts" -o ConnectTimeout=5 -i "$KEY" "ubuntu@$name" true 2>/dev/null; then break; fi
    sleep 4
  done
done

LOG="$ROOT/evidence/install-virtax.txt"
: > "$LOG"
log "dry run"
(cd "$HERE" && "$BIN/virtax-install" up cluster.toml --state .virtax-state --dry-run) 2>&1 | tee -a "$LOG"
log "up (this installs and joins the nodes; may take a few minutes)"
(cd "$HERE" && "$BIN/virtax-install" up cluster.toml --state .virtax-state) 2>&1 | tee -a "$LOG"

API_KEY_FILE="$HERE/.virtax-state/api-key"
[[ -f "$API_KEY_FILE" ]] || die "installer did not write $API_KEY_FILE"
chmod 700 "$HERE/.virtax-state" || true
chmod 600 "$API_KEY_FILE"

# --- vx CLI ---
if [[ ! -x "$HOME/.local/bin/vx" ]]; then
  log "installing vx"
  curl -fsSL https://storage.googleapis.com/virtax-releases/install-vx.sh | sh
fi

# --- .env (secret written silently; only variable names printed) ---
python3 - "$ROOT/.env" "$STATE" "$API_KEY_FILE" <<'PY'
import json, os, sys
env_path, state_path, key_path = sys.argv[1:4]
s = json.load(open(state_path))
key = open(key_path).read().strip()
lines = []
if os.path.exists(env_path):
    lines = [l.rstrip("\n") for l in open(env_path) if not l.startswith("VIRTAX_API_KEY=")]
kv = {
    "VIRTAX_API": s["control"]["publicIp"],
    "OFFSHOOT_PUBLIC_HOST": s["control"]["publicIp"],
}
out = []
seen = set()
for l in lines:
    if "=" in l and not l.lstrip().startswith("#"):
        k = l.split("=", 1)[0]
        if k in kv:
            out.append(f"{k}={kv[k]}"); seen.add(k); continue
    out.append(l)
for k, v in kv.items():
    if k not in seen: out.append(f"{k}={v}")
out.append(f"VIRTAX_API_KEY={key}")
open(env_path, "w").write("\n".join(out) + "\n")
os.chmod(env_path, 0o600)
print("wrote .env keys: " + ", ".join(sorted(list(kv) + ["VIRTAX_API_KEY"])))
PY

set -a; . "$ROOT/.env"; set +a
log "checking cluster"
vx cluster version
vx node list
log "done; cluster reachable at $VIRTAX_API"
