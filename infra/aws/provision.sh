#!/usr/bin/env bash
# Provision the Offshoot AWS test cluster in us-east-1a. Idempotent; all resources tagged offshoot=1.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
HERE="$ROOT/infra/aws"
REGION="${OFFSHOOT_AWS_REGION:-ap-southeast-1}"
AZ="${OFFSHOOT_AWS_AZ:-ap-southeast-1a}"
KEY_NAME="offshoot-key"
SSH_KEY="${SSH_KEY:-$HOME/.ssh/id_ed25519}"
STATE="$ROOT/.offshoot/aws-state.json"
CLUSTER="$HERE/cluster.toml"

mkdir -p "$ROOT/.offshoot"
export AWS_REGION="$REGION" AWS_DEFAULT_REGION="$REGION"

log() { printf '[provision] %s\n' "$*" >&2; }
die() { printf '[provision] ERROR: %s\n' "$*" >&2; exit 1; }

operator_cidr() {
  local ip
  ip="$(curl -fsS https://checkip.amazonaws.com | tr -d '[:space:]')"
  [[ "$ip" =~ ^[0-9.]+$ ]] || die "could not determine operator public IP (got '$ip')"
  printf '%s/32' "$ip"
}

awsout() { aws --region "$REGION" --output text "$@"; }

AWS_ACCOUNT="$(awsout sts get-caller-identity --query Account)"
AMI="$(awsout ssm get-parameter --name /aws/service/canonical/ubuntu/server/24.04/stable/current/amd64/hvm/ebs-gp3/ami-id --query Parameter.Value)"
[[ "$AMI" == ami-* ]] || die "could not resolve Ubuntu 24.04 AMI (got '$AMI')"

VPC_ID="$(awsout ec2 describe-vpcs --filters Name=isDefault,Values=true --query 'Vpcs[0].VpcId')"
[[ "$VPC_ID" == vpc-* ]] || die "no default VPC in $REGION"
SUBNET_ID="$(awsout ec2 describe-subnets --filters Name=vpc-id,Values="$VPC_ID" Name=availability-zone,Values="$AZ" --query 'Subnets[0].SubnetId')"
[[ "$SUBNET_ID" == subnet-* ]] || die "no subnet in $AZ of default VPC"
SUBNET_CIDR="$(awsout ec2 describe-subnets --subnet-ids "$SUBNET_ID" --query 'Subnets[0].CidrBlock')"
log "account=$AWS_ACCOUNT vpc=$VPC_ID subnet=$SUBNET_ID ($SUBNET_CIDR) az=$AZ ami=$AMI"

# --- key pair (import the founder's existing public key) ---
if ! aws ec2 describe-key-pairs --key-names "$KEY_NAME" >/dev/null 2>&1; then
  [[ -f "$SSH_KEY.pub" ]] || die "missing public key $SSH_KEY.pub"
  aws ec2 import-key-pair --key-name "$KEY_NAME" --public-key-material "fileb://$SSH_KEY.pub" >/dev/null
  log "imported key pair $KEY_NAME"
fi

# --- S3 bucket for the virtax pool ---
BUCKET="offshoot-pool-${AWS_ACCOUNT}-${REGION}"
if ! aws s3api head-bucket --bucket "$BUCKET" >/dev/null 2>&1; then
  if [[ "$REGION" == "us-east-1" ]]; then
    aws s3api create-bucket --bucket "$BUCKET" --region "$REGION" >/dev/null
  else
    aws s3api create-bucket --bucket "$BUCKET" --region "$REGION" --create-bucket-configuration "LocationConstraint=$REGION" >/dev/null
  fi
  aws s3api put-public-access-block --bucket "$BUCKET" --public-access-block-configuration \
    'BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true' >/dev/null
  aws s3api put-bucket-tagging --bucket "$BUCKET" --tagging 'TagSet=[{Key=offshoot,Value=1}]' >/dev/null
  log "created bucket $BUCKET"
fi

# --- IAM role for the worker (S3 access via instance metadata) ---
ROLE_NAME="offshoot-worker"
PROFILE_NAME="offshoot-worker"
if ! aws iam get-role --role-name "$ROLE_NAME" >/dev/null 2>&1; then
  aws iam create-role --role-name "$ROLE_NAME" --tags Key=offshoot,Value=1 \
    --assume-role-policy-document '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"ec2.amazonaws.com"},"Action":"sts:AssumeRole"}]}' >/dev/null
  log "created role $ROLE_NAME"
fi
POLICY_DOC="$(cat <<EOF
{"Version":"2012-10-17","Statement":[
 {"Effect":"Allow","Action":["s3:ListBucket"],"Resource":["arn:aws:s3:::${BUCKET}"]},
 {"Effect":"Allow","Action":["s3:GetObject","s3:PutObject","s3:DeleteObject","s3:ListMultipartUploadParts","s3:AbortMultipartUpload"],"Resource":["arn:aws:s3:::${BUCKET}/cluster-1/*"]}
]}
EOF
)"
aws iam put-role-policy --role-name "$ROLE_NAME" --policy-name "offshoot-pool" --policy-document "$POLICY_DOC"
if ! aws iam get-instance-profile --instance-profile-name "$PROFILE_NAME" >/dev/null 2>&1; then
  aws iam create-instance-profile --instance-profile-name "$PROFILE_NAME" --tags Key=offshoot,Value=1 >/dev/null
  aws iam add-role-to-instance-profile --instance-profile-name "$PROFILE_NAME" --role-name "$ROLE_NAME"
  log "created instance profile $PROFILE_NAME"
fi
PROFILE_ARN="$(awsout iam get-instance-profile --instance-profile-name "$PROFILE_NAME" --query 'InstanceProfile.Arn')"

# --- security group and operator-IP rules ---
SG_ID="$(awsout ec2 describe-security-groups --filters Name=group-name,Values=offshoot-sg Name=vpc-id,Values="$VPC_ID" --query 'SecurityGroups[0].GroupId')"
if [[ "$SG_ID" != sg-* ]]; then
  SG_ID="$(awsout ec2 create-security-group --group-name offshoot-sg --description 'Offshoot hackathon cluster' --vpc-id "$VPC_ID" --tag-specifications 'ResourceType=security-group,Tags=[{Key=Name,Value=offshoot-sg},{Key=offshoot,Value=1}]' --query GroupId)"
  log "created security group $SG_ID"
fi
if ! aws ec2 describe-security-groups --group-ids "$SG_ID" --query "SecurityGroups[0].IpPermissions[?UserIdGroupPairs[?GroupId=='$SG_ID']]" --output text | grep -q .; then
  aws ec2 authorize-security-group-ingress --group-id "$SG_ID" --ip-permissions \
    "[{\"IpProtocol\":\"-1\",\"UserIdGroupPairs\":[{\"GroupId\":\"$SG_ID\",\"Description\":\"offshoot-self\"}]}]" >/dev/null || true
fi

sync_operator_rules() {
  local cidr old
  cidr="$(operator_cidr)"
  local existing
  existing="$(aws ec2 describe-security-groups --group-ids "$SG_ID" --query 'SecurityGroups[0].IpPermissions' --output json)"
  old="$(printf '%s' "$existing" | python3 -c 'import sys,json
rules=json.load(sys.stdin)
for r in rules:
  for ir in r.get("IpRanges",[]):
    if ir.get("Description")=="offshoot-operator" and "/32" in ir.get("CidrIp",""):
      print(ir["CidrIp"])' | sort -u)"
  if [[ -n "$old" ]]; then
    local revoke="[]"
    while read -r c; do
      [[ -z "$c" ]] && continue
      revoke="$(printf '%s' "$revoke" | python3 -c 'import sys,json
rev=json.load(sys.stdin); c=sys.argv[1]
for proto, ports in (("tcp", [(22,22),(7400,7400),(30000,32767)]), ("udp", [(30000,32767)])):
  for a,b in ports:
    rev.append({"IpProtocol":proto,"FromPort":a,"ToPort":b,"IpRanges":[{"CidrIp":c,"Description":"offshoot-operator"}]})
print(json.dumps(rev))' "$c")"
    done <<< "$old"
    if [[ "$revoke" != "[]" ]]; then
      aws ec2 revoke-security-group-ingress --group-id "$SG_ID" --ip-permissions "$revoke" >/dev/null 2>&1 || true
    fi
  fi
  aws ec2 authorize-security-group-ingress --group-id "$SG_ID" --ip-permissions "$(python3 - "$cidr" <<'PY'
import json,sys
cidr=sys.argv[1]
perms=[]
for proto, ports in (("tcp", [(22,22),(7400,7400),(30000,32767)]), ("udp", [(30000,32767)])):
    for a,b in ports:
        perms.append({"IpProtocol":proto,"FromPort":a,"ToPort":b,"IpRanges":[{"CidrIp":cidr,"Description":"offshoot-operator"}]})
print(json.dumps(perms))
PY
)" >/dev/null 2>&1 || true
  log "operator ingress allowed from $cidr"
}
sync_operator_rules

# --- Elastic IPs (stable endpoints across stop/start) ---
ensure_eip() {
  local name="$1" ip
  ip="$(awsout ec2 describe-addresses --filters Name=tag:Name,Values="$name" --query 'Addresses[0].AllocationId')"
  if [[ "$ip" != eipalloc-* ]]; then
    ip="$(awsout ec2 allocate-address --domain vpc --tag-specifications "ResourceType=elastic-ip,Tags=[{Key=Name,Value=$name},{Key=offshoot,Value=1}]" --query AllocationId)"
    log "allocated $name ($ip)"
  fi
  printf '%s' "$ip"
}
CONTROL_EIP_ALLOC="$(ensure_eip offshoot-control-ip)"
WORKER_EIP_ALLOC="$(ensure_eip offshoot-worker-ip)"

# --- instances ---
find_instance() {
  aws ec2 describe-instances --filters Name=tag:offshoot,Values=1 Name=tag:Name,Values="$1" \
    Name=instance-state-name,Values=pending,running,stopping,stopped \
    --query 'Reservations[0].Instances[0].InstanceId' --output text
}
wait_ssm() {
  local ip="$1" name="$2" n
  for n in $(seq 1 40); do
    if ssh -o BatchMode=yes -o UserKnownHostsFile=/dev/null -o StrictHostKeyChecking=no -o LogLevel=ERROR -o ConnectTimeout=5 \
      -i "$SSH_KEY" "ubuntu@$ip" 'echo ssh-ok' 2>/dev/null | grep -q ssh-ok; then return 0; fi
    sleep 6
  done
  die "SSH to $name at $ip did not become ready"
}

launch_instance() {
  local name="$1" type="$2" size="$3" userdata="$4" profile="$5"
  local id
  id="$(find_instance "$name")"
  if [[ "$id" != i-* ]]; then
    local extra=()
    [[ -n "$profile" ]] && extra+=(--iam-instance-profile "Arn=$PROFILE_ARN")
    if [[ "$type" == m8i.* ]]; then extra+=(--cpu-options NestedVirtualization=enabled); fi
    id="$(awsout ec2 run-instances --image-id "$AMI" --instance-type "$type" --key-name "$KEY_NAME" \
      --security-group-ids "$SG_ID" --subnet-id "$SUBNET_ID" "${extra[@]}" \
      --block-device-mappings "[{\"DeviceName\":\"/dev/sda1\",\"Ebs\":{\"VolumeSize\":$size,\"VolumeType\":\"gp3\",\"DeleteOnTermination\":true,\"Encrypted\":true}}]" \
      --user-data "file://$userdata" \
      --tag-specifications "ResourceType=instance,Tags=[{Key=Name,Value=$name},{Key=offshoot,Value=1}]" "ResourceType=volume,Tags=[{Key=Name,Value=$name-vol},{Key=offshoot,Value=1}]" \
      --query 'Instances[0].InstanceId')"
    log "launched $name ($id, $type, ${size}GB gp3)"
  fi
  printf '%s' "$id"
}
CONTROL_ID="$(launch_instance offshoot-control m7i.large 20 "$HERE/cloud-init-control.yaml" "")"
WORKER_ID="$(launch_instance offshoot-worker m8i.xlarge 40 "$HERE/cloud-init-worker.yaml" "$PROFILE_NAME")"

log "waiting for instances to run..."
aws ec2 wait instance-running --instance-ids "$CONTROL_ID" "$WORKER_ID"
aws ec2 wait instance-status-ok --instance-ids "$CONTROL_ID" "$WORKER_ID"

associate_eip() {
  local alloc="$1" id="$2"
  local cur
  cur="$(awsout ec2 describe-addresses --allocation-ids "$alloc" --query 'Addresses[0].InstanceId')"
  if [[ "$cur" != "$id" ]]; then
    aws ec2 associate-address --instance-id "$id" --allocation-id "$alloc" --allow-reassociation >/dev/null
    log "associated $alloc with $id"
  fi
}
associate_eip "$CONTROL_EIP_ALLOC" "$CONTROL_ID"
associate_eip "$WORKER_EIP_ALLOC" "$WORKER_ID"

info() {
  aws ec2 describe-instances --instance-ids "$1" --query 'Reservations[0].Instances[0].{public:PublicIpAddress,private:PrivateIpAddress,iface:NetworkInterfaces[0].NetworkInterfaceId}' --output json
}
CONTROL_PUBLIC="$(awsout ec2 describe-addresses --allocation-ids "$CONTROL_EIP_ALLOC" --query 'Addresses[0].PublicIp')"
WORKER_PUBLIC="$(awsout ec2 describe-addresses --allocation-ids "$WORKER_EIP_ALLOC" --query 'Addresses[0].PublicIp')"
CONTROL_PRIVATE="$(awsout ec2 describe-instances --instance-ids "$CONTROL_ID" --query 'Reservations[0].Instances[0].PrivateIpAddress')"
WORKER_PRIVATE="$(awsout ec2 describe-instances --instance-ids "$WORKER_ID" --query 'Reservations[0].Instances[0].PrivateIpAddress')"
CONTROL_ENI="$(awsout ec2 describe-instances --instance-ids "$CONTROL_ID" --query 'Reservations[0].Instances[0].NetworkInterfaces[0].NetworkInterfaceId')"
log "control=$CONTROL_PUBLIC ($CONTROL_PRIVATE) worker=$WORKER_PUBLIC ($WORKER_PRIVATE)"

# --- secondary private IP on the control instance for the ingress node ---
SECONDARY_IP="$(python3 -c 'import json,sys
try:
    s=json.load(open(sys.argv[1]))
    print(s.get("controlSecondary") or "")
except Exception:
    print("")' "$STATE")"
assigned_ips="$(awsout ec2 describe-network-interfaces --network-interface-ids "$CONTROL_ENI" --query 'NetworkInterfaces[0].PrivateIpAddresses[].PrivateIpAddress')"
if ! printf '%s\n' $assigned_ips | grep -qx "${SECONDARY_IP:-none}"; then
  SECONDARY_IP=""
  mapfile -t CANDIDATES < <(python3 - "$SUBNET_CIDR" <<'PY'
import ipaddress,sys
net=ipaddress.ip_network(sys.argv[1])
for n in range(11,60):
    addr=str(net[n])
    if addr not in ("0.0.0.0",):
        print(addr)
PY
)
  for ip in "${CANDIDATES[@]}"; do
    if aws ec2 assign-private-ip-addresses --network-interface-id "$CONTROL_ENI" --private-ip-addresses "$ip" >/dev/null 2>&1; then
      SECONDARY_IP="$ip"; break
    fi
  done
  [[ -n "$SECONDARY_IP" ]] || die "could not assign a secondary private IP on $CONTROL_ENI"
  log "assigned secondary private IP $SECONDARY_IP"
fi
SUBNET_PREFIX="$(python3 -c 'import ipaddress,sys;print(ipaddress.ip_network(sys.argv[1]).prefixlen)' "$SUBNET_CIDR")"

# --- SSH, HWE kernel 6.17 on both hosts ---
wait_ssm "$CONTROL_PUBLIC" control
wait_ssm "$WORKER_PUBLIC" worker

hwe() {
  local ip="$1" name="$2"
  local k
  k="$(ssh -o BatchMode=yes -o UserKnownHostsFile=/dev/null -o StrictHostKeyChecking=no -o LogLevel=ERROR -i "$SSH_KEY" "ubuntu@$ip" 'uname -r')"
  if python3 -c 'import sys
def v(s): return tuple(int(x) for x in s.split("-")[0].split(".")[:2])
sys.exit(0 if v(sys.argv[1]) >= (6,17) else 1)' "$k"; then
    log "$name already on kernel $k"
    return 0
  fi
  log "$name kernel $k < 6.17: installing linux-generic-hwe-24.04 and rebooting"
  ssh -o BatchMode=yes -o UserKnownHostsFile=/dev/null -o StrictHostKeyChecking=no -o LogLevel=ERROR -i "$SSH_KEY" "ubuntu@$ip" \
    'sudo cloud-init status --wait >/dev/null 2>&1 || true; for i in 1 2 3 4 5; do sudo DEBIAN_FRONTEND=noninteractive apt-get -o DPkg::Lock::Timeout=120 update -qq && sudo DEBIAN_FRONTEND=noninteractive apt-get -y -qq -o DPkg::Lock::Timeout=120 install linux-generic-hwe-24.04 && break; sleep 10; done; sudo reboot' || true
  sleep 10
  wait_ssm "$ip" "$name"
  k="$(ssh -o BatchMode=yes -o UserKnownHostsFile=/dev/null -o StrictHostKeyChecking=no -o LogLevel=ERROR -i "$SSH_KEY" "ubuntu@$ip" 'uname -r')"
  python3 -c 'import sys
def v(s): return tuple(int(x) for x in s.split("-")[0].split(".")[:2])
if v(sys.argv[1]) < (6,17): sys.exit("kernel still too old: "+sys.argv[1])' "$k" || die "$name did not boot kernel >= 6.17"
  log "$name now on kernel $k"
}
hwe "$CONTROL_PUBLIC" control
hwe "$WORKER_PUBLIC" worker

CONTROL_IFACE="$(ssh -o BatchMode=yes -o UserKnownHostsFile=/dev/null -o StrictHostKeyChecking=no -o LogLevel=ERROR -i "$SSH_KEY" "ubuntu@$CONTROL_PUBLIC" "ip -4 route show default | awk '{print \$5}' | head -n1")"
WORKER_IFACE="$(ssh -o BatchMode=yes -o UserKnownHostsFile=/dev/null -o StrictHostKeyChecking=no -o LogLevel=ERROR -i "$SSH_KEY" "ubuntu@$WORKER_PUBLIC" "ip -4 route show default | awk '{print \$5}' | head -n1")"
[[ -n "$CONTROL_IFACE" && -n "$WORKER_IFACE" ]] || die "could not detect network interfaces"
IFACE="$CONTROL_IFACE"

# Persist the secondary ingress address on the control host.
ssh -o BatchMode=yes -o UserKnownHostsFile=/dev/null -o StrictHostKeyChecking=no -o LogLevel=ERROR -i "$SSH_KEY" "ubuntu@$CONTROL_PUBLIC" \
  "printf '%s\n' '[Unit]' 'Description=Add Offshoot ingress secondary address' 'After=network-online.target' 'Wants=network-online.target' '' '[Service]' 'Type=oneshot' 'RemainAfterExit=yes' 'ExecStart=/bin/sh -c \"ip addr replace $SECONDARY_IP/$SUBNET_PREFIX dev $IFACE\"' '' '[Install]' 'WantedBy=multi-user.target' | sudo tee /etc/systemd/system/offshoot-secondary-ip.service >/dev/null && sudo systemctl daemon-reload && sudo systemctl enable --now offshoot-secondary-ip.service"

# --- state + rendered cluster.toml (gitignored) ---
python3 - "$STATE" <<PY
import json,sys
state={
 "account": "$AWS_ACCOUNT", "region": "$REGION", "az": "$AZ",
 "vpcId": "$VPC_ID", "subnetId": "$SUBNET_ID", "subnetCidr": "$SUBNET_CIDR",
 "securityGroupId": "$SG_ID", "keyName": "$KEY_NAME", "sshKey": "$SSH_KEY",
 "bucket": "$BUCKET", "ami": "$AMI", "profileName": "$PROFILE_NAME",
 "control": {"id":"$CONTROL_ID","publicIp":"$CONTROL_PUBLIC","privateIp":"$CONTROL_PRIVATE","interface":"$CONTROL_IFACE","eipAllocationId":"$CONTROL_EIP_ALLOC","instanceType":"m7i.large"},
 "worker": {"id":"$WORKER_ID","publicIp":"$WORKER_PUBLIC","privateIp":"$WORKER_PRIVATE","interface":"$WORKER_IFACE","eipAllocationId":"$WORKER_EIP_ALLOC","instanceType":"m8i.xlarge"},
 "controlSecondary": "$SECONDARY_IP", "subnetPrefix": $SUBNET_PREFIX,
 "clusterVersion": "latest"
}
json.dump(state, open(sys.argv[1],"w"), indent=2)
PY
chmod 600 "$STATE"

python3 - "$HERE/cluster.toml.template" "$CLUSTER" "$STATE" <<'PY'
import sys
tpl=open(sys.argv[1]).read()
import json
s=json.load(open(sys.argv[3]))
for k,v in {
 "CONTROL_PRIVATE": s["control"]["privateIp"],
 "CONTROL_PUBLIC": s["control"]["publicIp"],
 "CONTROL_SECONDARY": s["controlSecondary"],
 "WORKER_PRIVATE": s["worker"]["privateIp"],
 "WORKER_PUBLIC": s["worker"]["publicIp"],
 "BUCKET": s["bucket"],
 "S3_ENDPOINT": f"https://s3.{s['region']}.amazonaws.com",
 "REGION": s["region"],
 "CONTROL_IFACE": s["control"]["interface"],
 "WORKER_IFACE": s["worker"]["interface"],
}.items():
    tpl=tpl.replace("{{"+k+"}}", v)
assert "{{" not in tpl, "unreplaced placeholder"
open(sys.argv[2],"w").write(tpl)
PY
chmod 600 "$CLUSTER"

log "done. control=$CONTROL_PUBLIC worker=$WORKER_PUBLIC secondary=$SECONDARY_IP iface=$IFACE bucket=$BUCKET"
log "ssh: ssh -i $SSH_KEY ubuntu@$CONTROL_PUBLIC   (worker: ubuntu@$WORKER_PUBLIC)"
