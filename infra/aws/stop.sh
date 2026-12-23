#!/usr/bin/env bash
# Stop both instances: compute billing pauses; EBS volumes and Elastic IPs stay.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
STATE="$ROOT/.offshoot/aws-state.json"
REGION="us-east-1"
[[ -f "$STATE" ]] || { echo "missing $STATE" >&2; exit 1; }
read -r CONTROL WORKER < <(python3 -c 'import json,sys;s=json.load(open(sys.argv[1]));print(s["control"]["id"], s["worker"]["id"])' "$STATE")
aws --region "$REGION" ec2 stop-instances --instance-ids "$CONTROL" "$WORKER" >/dev/null
aws --region "$REGION" ec2 wait instance-stopped --instance-ids "$CONTROL" "$WORKER"
echo "stopped $CONTROL $WORKER (EBS/EIP charges continue; ~\$0.27/day)"
