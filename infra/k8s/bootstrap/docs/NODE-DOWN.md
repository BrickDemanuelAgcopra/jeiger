# The server is down

Production is **one** EC2 host since ADR-178 (TASK-235): `jeiger-prod-1`, `i-030f6044e65c74bc6`,
`us-east-2`, Elastic IP `3.14.206.214`. When it is down, the whole site is down — there is no second
server to carry it. (The three-server Contabo version of this page, written from the 2026-11-05 incident
in TASK-232, is in git history.)

Reads are safe to run any time. **Writes** are marked, and are the owner's.

## How you find out

All of these come from **outside** the host, so they still arrive when it is gone:

| Signal                               | From                                             | After about |
| ------------------------------------ | ------------------------------------------------ | ----------- |
| `jeiger-api-ready-down`              | Route 53 health check on `api.jeiger.com` (mgmt) | 2 min       |
| `jeiger-prod-1-system-check-recover` | EC2 system status check; it also **recovers** it | 2 min       |
| `jeiger-prod-watchdog-silent`        | no Alertmanager heartbeat (`jeiger-alert-relay`) | 10 min      |

Each is an email and a Telegram message (`infra/aws/jeiger-alert-relay.yaml`). Alerts from inside the
cluster (`KubePodCrashLooping`, the JEIGER rules) arrive only while Prometheus and Alertmanager run.

A deploy that fails at "Cluster credentials from the GitHub OIDC token" with every server timing out is
the same thing seen from GitHub.

## 1. Look

Session Manager, no SSH (port 22 is closed, q1346):

```
aws ssm start-session --target i-030f6044e65c74bc6 --region us-east-2
# or: workload account → EC2 → jeiger-prod-1 → Connect → Session Manager
```

If that connects:

```
sudo k3s kubectl get nodes
sudo k3s kubectl get pods -A | grep -v -e Running -e Completed
sudo k3s kubectl get sts -A                       # every store 1/1?
systemctl status k3s --no-pager | head -5
findmnt /var/lib/rancher                          # the data volume is mounted
```

If it does not: EC2 console → the instance → **Status checks**, and **Actions → Monitor and troubleshoot →
Get system log** (the console output, readable with the host down).

## 2. Which case it is

- **System status check failed** (AWS's hardware): the recover alarm moves the instance to new hardware
  with the same volumes, private IP and Elastic IP, in about 5–15 minutes. Wait for it.
- **Instance status check failed**, or the host answers nothing while AWS says it is fine (a hung kernel,
  2026-11-05's stopped systemd): **reboot it** — Instance state → Reboot (**write**). If a reboot does
  not take within 5 minutes, Stop then Start (**write**; same volumes and Elastic IP, new hardware).
- **Up, but k3s is not:** `journalctl -u k3s -n 80 --no-pager`. A data volume that did not mount stops k3s
  on purpose (`RequiresMountsFor`, `00-ec2-data-volume.sh`): look at `lsblk` and `dmesg` for the volume.
- **The volume or the AZ is gone:** `RESTORE-EC2.md` — a new instance from the last hourly snapshot, in
  another AZ, ≤ 1 h of data lost (PostgreSQL can recover further from the off-site WAL archive).

After any reboot, read why the previous boot ended:

```
sudo journalctl --list-boots | tail -3
sudo journalctl -b -1 -n 40 --no-pager
```

## 3. Check what did not heal

- **Every store at 1/1** (`get sts -A`, `get cluster -n prod-data`). On one host a StatefulSet pod comes
  back with the node; nothing waits on quorum any more.
- **Redis** starts from its append-only file. If it crash-loops with `Bad file format reading the append
only file`, the journal was cut off by the crash: `redis-check-aof --fix` on it is the repair, and there
  is no replica to rebuild from — sessions and queues are what is lost, people sign in again.
- **api-core** and the workers return to their floor within about 15 minutes (`get hpa -n prod`).
- **The off-site copy** caught up: `sudo ./infra/k8s/data/configure-offsite.sh prod --status`.

## 4. A release that was blocked

Re-run only the failed job once the host is back. The images are already built:

```
gh run rerun <deploy run id> --failed
```

## Patching

`01-harden-vps.sh` in EC2 mode leaves apt to download security updates only; nothing reboots the one
host by itself, because every reboot is an outage. Kernel and core updates are applied in an announced
window: `apt-get upgrade`, then Reboot (**write**), then §1's checks.
