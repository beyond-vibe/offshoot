#!/usr/bin/env bash
# Destroy every Offshoot AWS resource. Requires --yes; pass --purge-bucket to delete the S3 pool bucket too.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
STATE="$ROOT/.offshoot/aws-state.json"
REGION="$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1])).get("region","ap-southeast-1"))' "$STATE")"
YES=0; PURGE=0
for a in "$@"; do case "$a" in --yes) YES=1;; --purge-bucket) PURGE=1;; *) echo "unknown arg: $a" >&2; exit 2;; esac; done
[[ "$YES" == 1 ]] || { echo "refusing without --yes" >&2; exit 1; }
[[ -f "$STATE" ]] || { echo "missing $STATE" >&2; exit 1; }
read -r CONTROL WORKER SG BUCKET ROLE PROFILE KEYNAME CONTROL_EIP WORKER_EIP < <(python3 -c '
import json,sys
s=json.load(open(sys.argv[1]))
print(s["control"]["id"], s["worker"]["id"], s["securityGroupId"], s["bucket"], s["profileName"], s["profileName"], s["keyName"], s["control"]["eipAllocationId"], s["worker"]["eipAllocationId"])
' "$STATE")
echo "terminating $CONTROL $WORKER"
aws --region "$REGION" ec2 terminate-instances --instance-ids "$CONTROL" "$WORKER" >/dev/null
aws --region "$REGION" ec2 wait instance-terminated --instance-ids "$CONTROL" "$WORKER"
for eip in "$CONTROL_EIP" "$WORKER_EIP"; do
  if aws --region "$REGION" ec2 describe-addresses --allocation-ids "$eip" >/dev/null 2>&1; then
    aws --region "$REGION" ec2 release-address --allocation-id "$eip" >/dev/null || true
  fi
done
aws --region "$REGION" ec2 delete-security-group --group-id "$SG" >/dev/null 2>&1 || true
aws ec2 delete-key-pair --key-name "$KEYNAME" >/dev/null 2>&1 || true
aws iam remove-role-from-instance-profile --instance-profile-name "$PROFILE" --role-name "$ROLE" >/dev/null 2>&1 || true
aws iam delete-instance-profile --instance-profile-name "$PROFILE" >/dev/null 2>&1 || true
aws iam delete-role-policy --role-name "$ROLE" --policy-name offshoot-pool >/dev/null 2>&1 || true
aws iam delete-role --role-name "$ROLE" >/dev/null 2>&1 || true
if [[ "$PURGE" == 1 ]]; then
  aws s3 rm "s3://$BUCKET" --recursive >/dev/null 2>&1 || true
  aws s3api delete-bucket --bucket "$BUCKET" --region "$REGION" >/dev/null 2>&1 || true
else
  echo "bucket kept: s3://$BUCKET (pass --purge-bucket to delete)"
fi
rm -f "$ROOT/infra/aws/cluster.toml" "$STATE"
echo "teardown done; remaining tagged EC2 resources:"
aws --region "$REGION" ec2 describe-instances --filters Name=tag:offshoot,Values=1 Name=instance-state-name,Values=pending,running,stopping,stopped --query 'Reservations[].Instances[].InstanceId' --output text || true
