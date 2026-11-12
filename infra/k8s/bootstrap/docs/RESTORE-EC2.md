# Restore the EC2 host from a snapshot

ADR-178 §3 · TASK-235. Use this when `jeiger-prod-1`'s volumes are lost or corrupted, or its
Availability Zone is down. A hardware fault on the host needs none of it: EC2 automatic recovery
(`jeiger-prod-1-system-check-recover`) brings the same instance back with the same volumes, IP and
Elastic IP in about 5–15 minutes.

**Recovery point:** the last hourly snapshot (≤ 1 h). PostgreSQL can do better from the off-site WAL
archive (`infra/k8s/data/docs/PITR.md`, ≤ 15 min behind), but only after the cluster is up again.

**Every step is a write and the owner's** (console, Session Manager). Claude verifies read-only.

**Status:** written before the first rehearsal. TASK-235's acceptance runs it once into another AZ and
`03-verify.sh prod` must pass. Until then, treat each step as untested.

## 1. Pick the snapshot pair — workload account, Ohio

Data Lifecycle Manager snapshots **both** volumes of the instance together (policy
`policy-06b6aa0e6074320a3`, tag `backup=jeiger-prod`). EC2 → Snapshots, filter on the instance ID
`i-030f6044e65c74bc6`, and take the newest pair with the same start time:

- the **40 GiB** root volume (`/dev/sda1`);
- the **200 GiB** data volume (`/dev/sdb`), which holds `/var/lib/rancher`: k3s, etcd and every PVC.

<https://us-east-2.console.aws.amazon.com/ec2/home?region=us-east-2#Snapshots:>

## 2. Stop the old instance, if it still runs

Two hosts with the same sealing keys and the same data must never both serve. If `jeiger-prod-1` is
still running: Instance state → **Stop**. (Termination protection is on; leave it on until step 7.)

## 3. An image from the root snapshot

Select the root snapshot → Actions → **Create image from snapshot**: name `jeiger-prod-1-restore-<date>`,
architecture **x86_64**, root device name `/dev/sda1`, virtualization **hvm**, ENA **enabled**, boot mode
**uefi-preferred**. Create.

## 4. Launch from it — into the other AZ

AMIs → the new image → **Launch instance from AMI**. As in `docs/ops/AWS-SETUP.md` step 7:

- Name `jeiger-prod-1`; type `r7i.xlarge`; no key pair; security group `jeiger-prod-host`
- Subnet: **another AZ** than the lost one (`us-east-2b` if `us-east-2a` is down); auto-assign public IP on
- Storage: the root volume as the image has it, encrypted; **Add new volume** → `/dev/sdb`, **Snapshot** =
  the data snapshot from step 1, gp3, 3000 IOPS, 125 MB/s, encrypted, Delete on termination **off**
- IAM instance profile `jeiger-prod-host`; termination protection on; IMDSv2 only, hop limit 2
- Tag `backup` = `jeiger-prod`

Launch. The data volume carries the same filesystem UUID, so `/etc/fstab` mounts it at
`/var/lib/rancher` (`00-ec2-data-volume.sh`), and k3s starts — and **fails**, because its flags still
name the old private address. That is expected; step 5 fixes it.

## 5. Point k3s at the new address — Session Manager on the new instance

```sh
sudo -i
OLD_IP=172.31.6.139                                   # the address k3s was installed with
NEW_IP="$(hostname -I | awk '{print $1}')"            # this instance's private address
echo "$OLD_IP -> $NEW_IP"
systemctl stop k3s
# --node-ip, --advertise-address and --tls-san all carry the old address.
OLD_RE='172\.31\.6\.139'                             # the same, as a sed pattern
sed -i "s/${OLD_RE}/${NEW_IP}/g" /etc/systemd/system/k3s.service
systemctl daemon-reload
# Embedded etcd still lists one member at the old address. Reset the membership to this one member,
# with exactly the flags the unit starts k3s with (k3s docs: `k3s server --cluster-reset`).
args="$(systemctl show k3s -p ExecStart --value | sed -n 's/.*argv\[\]=\([^;]*\);.*/\1/p')"
$args --cluster-reset                                  # ends: "restart without --cluster-reset"
systemctl start k3s
k3s kubectl get nodes -o wide                         # jeiger-prod-1 Ready, INTERNAL-IP = NEW_IP
```

The node name is pinned (`--node-name=jeiger-prod-1`, `02-install-k3s.sh`), so every local-path volume
still finds its node. A host installed before that flag existed registers under its old hostname
instead: then also run `hostnamectl set-hostname ip-172-31-6-139` before `systemctl start k3s`.

## 6. Move the Elastic IP

EC2 → Elastic IPs → `3.14.206.214` → Actions → **Associate** → the new instance, "Allow reassociation".
DNS, `k8s.jeiger.com`, deploy.yml's `KUBE_API_SERVERS` and the Route 53 health check all follow the IP,
so nothing else changes. The API certificate already names the IP and `k8s.jeiger.com`.

## 7. Prove it, then tidy

```sh
cd /root/jeiger/infra/k8s/data && ./03-verify.sh prod           # the stores, the restore included
cd /root/jeiger/infra/k8s/bootstrap && HOST_MODE=ec2 EXPECT_EXTERNAL_IP=3.14.206.214 ./06-verify.sh
cd /root/jeiger && infra/release/smoke.sh --environment prod --tag "$(k3s kubectl -n prod get deploy api-core -o jsonpath='{.spec.template.spec.containers[0].image}' | sed 's/@.*//; s/.*://')" --ingress
cd /root/jeiger/infra/k8s/data && ./configure-offsite.sh prod --status
```

Then, owner:

- CloudWatch → alarm `jeiger-prod-1-system-check-recover` → Edit → the **new instance ID** (the alarm's
  Recover action is bound to one instance).
- The DLM policy follows the tag; nothing to change.
- Send Claude the new instance ID; `docs/ops/AWS-SETUP.md` and the memory record the old one.
- After a week: the old instance (termination protection off → Terminate) and its volumes.
