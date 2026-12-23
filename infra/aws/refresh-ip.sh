#!/usr/bin/env bash
# Update the operator IP allowed to reach SSH (22), the virtax API (7400) and public ports (30000-32767).
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
STATE="$ROOT/.offshoot/aws-state.json"
REGION="$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1])).get("region","ap-southeast-1"))' "$STATE")"
[[ -f "$STATE" ]] || { echo "missing $STATE; run provision.sh first" >&2; exit 1; }
SG_ID="$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["securityGroupId"])' "$STATE")"
CIDR="$(curl -fsS https://checkip.amazonaws.com | tr -d '[:space:]')/32"
existing="$(aws --region "$REGION" ec2 describe-security-groups --group-ids "$SG_ID" --query 'SecurityGroups[0].IpPermissions' --output json)"
revoke="$(printf '%s' "$existing" | python3 -c 'import sys,json
rules=json.load(sys.stdin); rev=[]
seen=set()
for r in rules:
  for ir in r.get("IpRanges",[]):
    if ir.get("Description")=="offshoot-operator":
      c=ir.get("CidrIp")
      if c in seen: continue
      seen.add(c)
      for proto, ports in (("tcp", [(22,22),(7400,7400),(30000,32767)]), ("udp", [(30000,32767)])):
        for a,b in ports:
          rev.append({"IpProtocol":proto,"FromPort":a,"ToPort":b,"IpRanges":[{"CidrIp":c,"Description":"offshoot-operator"}]})
print(json.dumps(rev))')"
if [[ "$revoke" != "[]" && "$revoke" != "" ]]; then
  aws --region "$REGION" ec2 revoke-security-group-ingress --group-id "$SG_ID" --ip-permissions "$revoke" >/dev/null 2>&1 || true
fi
aws --region "$REGION" ec2 authorize-security-group-ingress --group-id "$SG_ID" --ip-permissions "$(python3 - "$CIDR" <<'PY'
import json,sys
cidr=sys.argv[1]; perms=[]
for proto, ports in (("tcp", [(22,22),(7400,7400),(30000,32767)]), ("udp", [(30000,32767)])):
    for a,b in ports:
        perms.append({"IpProtocol":proto,"FromPort":a,"ToPort":b,"IpRanges":[{"CidrIp":cidr,"Description":"offshoot-operator"}]})
print(json.dumps(perms))
PY
)" >/dev/null
echo "operator ingress now $CIDR on $SG_ID"
