#!/usr/bin/env bash
# Start both instances, refresh the operator-IP rule, wait for health, and restore the ingress secondary address.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
STATE="$ROOT/.offshoot/aws-state.json"
REGION="$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1])).get("region","ap-southeast-1"))' "$STATE")"
[[ -f "$STATE" ]] || { echo "missing $STATE" >&2; exit 1; }
bash "$ROOT/infra/aws/refresh-ip.sh"
read -r CONTROL WORKER < <(python3 -c 'import json,sys;s=json.load(open(sys.argv[1]));print(s["control"]["id"], s["worker"]["id"])' "$STATE")
aws --region "$REGION" ec2 start-instances --instance-ids "$CONTROL" "$WORKER" >/dev/null
aws --region "$REGION" ec2 wait instance-running --instance-ids "$CONTROL" "$WORKER"
aws --region "$REGION" ec2 wait instance-status-ok --instance-ids "$CONTROL" "$WORKER"
read -r CIP CPUB KEY < <(python3 -c 'import json,sys;s=json.load(open(sys.argv[1]));print(s["control"]["privateIp"], s["control"]["publicIp"], s["sshKey"])' "$STATE")
for i in $(seq 1 30); do
  if ssh -o BatchMode=yes -o UserKnownHostsFile=/dev/null -o StrictHostKeyChecking=no -o LogLevel=ERROR -o ConnectTimeout=5 -i "$KEY" "ubuntu@$CPUB" \
      'sudo systemctl restart offshoot-secondary-ip.service 2>/dev/null || true; ip -4 -br addr show | grep -q "$1"' 2>/dev/null; then
    break
  fi
  sleep 4
done
echo "started; endpoints should be reachable (control $CPUB). Check: vx node list"
