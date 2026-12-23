# Offshoot AWS cluster (primary)

Two EC2 instances in the default VPC, `us-east-1a`:

| Role | Instance | Notes |
|---|---|---|
| worker | `m8i.xlarge` (4 vCPU, 16 GiB), 40 GB gp3 | EC2 **nested virtualization enabled** (`--cpu-options NestedVirtualization=enabled`); Ubuntu 24.04 + HWE kernel 6.17; instance profile `offshoot-worker` reads/writes the S3 pool |
| control + ingress | `m7i.large` (2 vCPU, 8 GiB), 20 GB gp3 | second private IP on the ENI for the ingress node (`offshoot-secondary-ip.service`) |

A general-purpose S3 bucket `offshoot-pool-<account>-us-east-1` is the virtax pool (`store = "s3"`, region `us-east-1`, prefix `cluster-1/data`). Two Elastic IPs keep endpoints stable across stop/start. The security group `offshoot-sg` allows all traffic between its members and only the operator's current public IP to reach TCP 22, 7400, 30000–32767 and UDP 30000–32767.

## Commands

```sh
bash infra/aws/provision.sh      # idempotent: creates/updates all resources, writes .offshoot/aws-state.json + infra/aws/cluster.toml (gitignored)
bash infra/aws/refresh-ip.sh     # after your public IP changes
bash infra/aws/stop.sh           # pause compute billing (EBS + EIPs continue, ~$0.27/day)
bash infra/aws/start.sh          # resume, refresh operator IP, restore ingress address
bash infra/aws/teardown.sh --yes # terminate instances, release EIPs, delete SG/role/key (bucket kept)
bash infra/aws/teardown.sh --yes --purge-bucket   # also empty + delete the S3 bucket
```

State and keys: `.offshoot/aws-state.json` (0600, gitignored), `$HOME/.ssh/id_ed25519` (imported as key pair `offshoot-key`), virtax installer state in `infra/aws/.virtax-state/` (0700, gitignored).

## Cost

On-demand list prices in `us-east-1` (Dec 2026): worker $0.2117/hr + control $0.1008/hr = **$7.50/day** compute, plus gp3 EBS, S3 storage/requests, two public IPv4 ($0.005/hr each) and minor transfer → roughly **$8/day**. To 2 Jan (10 days) ≈ $82–85; through ~17 days ≈ $136–140. Stop both instances when not building; teardown after the hackathon evidence is captured. Hard cap: ask the founder before spend reaches $120.

## virtax install

`infra/aws/install-virtax.sh` (T03) downloads `virtax-install`, renders nothing (cluster.toml is already rendered by provision.sh), runs `up --dry-run` then `up`, installs `vx`, and writes `VIRTAX_API`, `VIRTAX_API_KEY`, `OFFSHOOT_PUBLIC_HOST` to `.env` without printing the key.
