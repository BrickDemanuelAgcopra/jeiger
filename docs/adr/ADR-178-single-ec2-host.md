# ADR-178 — Production moves from three Contabo VPS to one AWS EC2 instance in Ohio

- **Status:** Accepted (owner, 2026-11-10: "go with AWS, start with the ADR"; the same day, on the region:
  the US is the main market and Asia a side market, so N. Virginia; 2026-11-11, Ohio, because the workload
  account's region policy allows nothing else, §1)
- **Date:** 2026-11-10 (region amended 2026-11-11)
- **Task:** TASK-235
- **Supersedes in part:** ADR-006 (the host only: "k3s on Contabo" becomes "k3s on one EC2 instance"; k3s,
  `--disable traefik` and the storage note stand) · ADR-044 (replica counts, required anti-affinity, the
  Sentinel quorum; CloudNativePG, the CNPG-I backup plugin, MinIO and the restore-verify CronJob stand) ·
  PDD §16's "primary + replica / 3 nodes / sentinel / 3 nodes" line
- **Stands unchanged:** ADR-043 (ingress, cert-manager DNS-01) · ADR-045 (the chart) · ADR-046 (a tag is the
  release; OIDC instead of a kubeconfig; §3, 6443 reachable from the internet; the smoke gate decides the
  rollback) · ADR-047 (observability)
- **Refs:** TASK-232 (the 2026-11-05 incident) · PRD §12 q185, q191, q1346 · `docs/ops/AWS-SETUP.md` ·
  `infra/helm/jeiger/values-prod.yaml` · `infra/k8s/data/overlays/prod/` · `infra/k8s/bootstrap/`

## Context

Production runs on three Contabo VPS (jeiger-1/2/3, 16 vCPU / 62 GiB each) as a three-server k3s cluster,
with every data store spread one copy per server (ADR-044). In five weeks it produced two kinds of trouble:

1. **A provider-level fault the cluster could not hide.** jeiger-2's disk is about 7× slower on synced writes
   than its peers (2026-10-11: 30.1 s vs 4.0/4.7 s for 1,000 4 KiB `dsync` writes), which kept Cassandra and
   Redis Sentinel unstable on it. Nothing in Kubernetes can fix a slow disk.
2. **The 2026-11-05 incident (TASK-232).** `unattended-upgrade` installed `libpcre2-8-0` on jeiger-1; systemd
   re-executed itself and stopped SSH, journald and networkd without rebooting; k3s's kubelet went NotReady
   for four days. The site stayed up on jeiger-2/3, but every StatefulSet ran short, `redis-haproxy` lost its
   master and api-core restart-looped, Prometheus and Alertmanager (one copy each, on jeiger-1) sent nothing,
   and the v0.7.29 deploy failed because `k8s.jeiger.com` named jeiger-1 only.

Three servers bought **quorum fragility** (Sentinel, Cassandra RF=3, two Postgres instances each needing a
healthy peer) and three times the patching and failure surface, while the provider gives no automatic
recovery, no snapshots and ticket-only hardware replacement. The owner asked for one host on a provider
that heals a hardware fault on its own, at a cost close to what three VPS cost in operator time.

Options compared on 2026-11-10 (third-party list prices, ~64 GiB). The comparison was made for Tokyo, where
production runs today; the choice of provider holds in the US, and the AWS row is repriced for `us-east-1`
and `us-east-2`, which cost the same, in Consequences:

| Option                                    | ~USD / month                                                                      | Hardware fault                                     | Restore elsewhere                             |
| ----------------------------------------- | --------------------------------------------------------------------------------- | -------------------------------------------------- | --------------------------------------------- |
| Contabo dedicated                         | from ~120–130 (no Tokyo quote)                                                    | ticket, hardware swap, hours+                      | ours to build                                 |
| Vultr bare metal (E-2288G, 128 GB)        | ~350 + backups                                                                    | ticket, hardware swap                              | ours to build, ~1–3 h                         |
| Akamai Dedicated 64 GB                    | ~576–691                                                                          | provider migration                                 | provider backups (paid)                       |
| **AWS EC2 r7i.2xlarge (8 vCPU / 64 GiB)** | **~470–520 on demand, ~340–390 with a 1-year Savings Plan, all-in (`us-east-1`)** | **automatic recovery, same EBS and IP, ~5–15 min** | **EBS snapshot into another AZ, ~30–60 min**  |
| Hetzner dedicated                         | lowest                                                                            | ticket, hardware swap                              | dedicated servers in Germany and Finland only |

## Decision

### 1. One EC2 instance, single-node k3s, Ohio

- **Region `us-east-2` (Ohio)**, one availability zone (`us-east-2a`; another if `r7i` is not offered in
  it). The main market is the US and Asia a side market (owner, 2026-11-10), so the host sits with the users
  who matter most; Ohio costs the same as N. Virginia, ~17% below Tokyo, and is ~10–15 ms from it. Asian
  users see a longer round trip (Tokyo to Ohio roughly 150–190 ms), which the request/response API and the
  turn-based, server-timed RPS rounds tolerate. SES already runs in `us-east-2`.
- **Why not N. Virginia, the first choice:** the instance lives in the workload account `176202287034`
  ("Curiosity Unlocked"), whose organization-root SCP `AdvancedModeRegionRestrictionSecurityControlPolicy`
  (`p-cflc734f`, generated by AWS's account setup) allows building **only in `us-east-2`** — in `us-east-1`
  only global services (IAM, Route 53, CloudFront, billing). Editing that policy risks being reverted or
  breaking the feature that owns it; running production in the management account puts the workload beside
  billing and the whole organization. The owner chose Ohio (2026-11-11). Ohio has also had narrower
  region-wide incidents than `us-east-1`.
- **Accounts:** the workload account holds the instance, its role, security group, Elastic IP, snapshots
  and the recovery alarm; the management account `960683359172` holds budgets, the off-site backup bucket
  and its IAM user, and the Route 53 health check with its alarm (Route 53 metrics exist only in
  `us-east-1`). The management account reaches the workload account through the role `JeigerOrgAdmin`,
  created by the service-managed StackSet `jeiger-member-admin-role` (`infra/aws/jeiger-member-admin-role.yaml`).
- **Instance `r7i.xlarge` while in development, `r7i.2xlarge` for real traffic** (owner, 2026-11-11: "xlarge",
  against a ~$300 a month development budget). `r7i.xlarge` is 4 vCPU / 32 GiB, x86-64. At production sizing
  the single-replica memory limits add to ~34 GiB (stores ~15, apps ~10, observability ~7, k3s and add-ons
  ~2) and a rolling deploy surges a second copy of each app pod, which 32 GiB cannot hold; so the development
  phase trims the stores — Cassandra 3 GiB (heap 1.5), OpenSearch 2 GiB (heap 1), PostgreSQL 2 GiB,
  Prometheus 1.5 GiB — in the prod overlay (TASK-235). **Amended 2027-01-01 (owner, TASK-341): `r7i.large`
  (2 vCPU / 16 GiB) for the rest of the development phase**, after a $239 December bill of which $197 was
  the instance. Measured before the move: 12.1 GiB in use, load average 0.7, but 3.55 CPU and 19.0 GiB of
  requests. So requests came down in every namespace to ~1.85 CPU and ~13.6 GiB (the table at the foot of
  `infra/helm/jeiger/values-prod.yaml`), the stores were trimmed again — Cassandra 2 GiB (heap 1),
  OpenSearch 1.5 GiB (heap 768 MiB), PostgreSQL 1 GiB, Redis 768 MiB, MinIO 1 GiB — and **a release replaces
  each pod in place** (`global.rollout`: `maxSurge: 0, maxUnavailable: 1`), because 16 GiB does not hold a
  second copy of every app: each deployable is down for about a minute per release, which the owner accepted.
  The move to `r7i.2xlarge` (8 vCPU / 64 GiB) is stop,
  change type, start: about 5 minutes, same volumes and Elastic IP, and the limits restored; its triggers are
  real users or the memory alerts. Graviton (`r8g`) is ~20% cheaper but `deploy.yml` builds amd64 only;
  an arm64 build is a later, separate change. Burstable `t` types are rejected: Cassandra and OpenSearch
  would exhaust the CPU credits.
- **Ubuntu Server 24.04 LTS**, **IMDSv2 required with a hop limit of 2** (a pod is one hop further from the
  metadata endpoint than the host), termination protection on, simplified automatic recovery on (the default
  for this type).
- **Disks:** EBS gp3, encrypted — 40 GB root and a 200 GB data volume mounted at `/var/lib/rancher` (both grow
  online, without downtime, when needed), where
  k3s's `local-path` provisioner puts every PersistentVolume. gp3's baseline 3,000 IOPS / 125 MB/s is
  provisioned, not shared, which is the jeiger-2 problem's answer.
- **k3s stays** (ADR-006), as one server. The chart, Sealed Secrets, CNPG, KEDA, cert-manager DNS-01,
  the observability stack and `deploy.yml` all carry over; a rewrite to docker-compose would discard the
  release pipeline ADR-046 built.

### 2. What a single node changes in the manifests

- **Apps (`values-prod.yaml`):** every deployable at 1 replica, rolling updates `maxSurge: 1`,
  `maxUnavailable: 0` (the new pod is ready before the old one stops); HPA/KEDA floors at 1 with a low
  ceiling; **PodDisruptionBudgets off** (a `minAvailable: 1` budget over one replica blocks every drain);
  topology spread and anti-affinity removed.
- **PostgreSQL:** CNPG `instances: 1`. WAL archiving and `archive_timeout` stay, so the recovery point is
  still five minutes.
- **Cassandra:** one node; keyspaces altered to `NetworkTopologyStrategy {'dc1': 1}` and
  `roles-keyspaces.cql` / `03-verify.sh` changed to match. `apps/api` sets one consistency level,
  `LOCAL_QUORUM` (the client default); over RF=1 that is the one replica, so no code changes.
- **Redis:** one node, no Sentinel; `REDIS_URL` names the node's Service. `redis-haproxy` is removed.
- **OpenSearch:** one node, `discovery.type: single-node`; index replicas 0, or every index stays yellow.
- **MinIO stays for now** (media and the CNPG backup bucket), on the EBS data volume. Moving media to S3
  changes `StorageService` (static keys today; an instance role needs the SDK's default credential chain)
  and the media origin, and is **not** part of the move.
- **Observability:** Prometheus and Alertmanager back to one replica each (TASK-232 raised them to two on
  separate nodes, which one node cannot place).

### 3. Durability and recovery

| Layer                | Mechanism                                                                                                                                           | Recovery point      |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| Host hardware fault  | EC2 automatic recovery + a CloudWatch `StatusCheckFailed_System` → recover alarm                                                                    | none lost           |
| Volume loss, AZ loss | Data Lifecycle Manager: one weekly EBS snapshot (Saturday 18:00 UTC), 1 kept while in development (owner, 2027-01-02; hourly ×48 + daily ×7 before) | ≤ 7 days            |
| PostgreSQL           | CNPG → MinIO `pg-backups` → **copied off-host to S3 in `us-east-1`, management account, every 10 min** (`offsite-mirror`)                           | ≤ 15 min            |
| Media                | both media buckets copied by the same job to the same Virginia bucket                                                                               | ≤ 15 min            |
| OpenSearch           | rebuilt from PostgreSQL by the indexer                                                                                                              | none (derived)      |
| Redis                | sessions, quotas and queues; not restored                                                                                                           | users sign in again |

The Virginia bucket (`jeiger-prod-offsite-virginia`) answers PRD §12 q191 ("not yet off-site") with a target
outside the host's region **and** account, so neither a regional incident nor a compromised workload account
reaches it.
The copy is the `offsite-mirror` CronJob (`infra/k8s/data/base/minio/offsite-mirror-cronjob.yaml`), an
`mc mirror --overwrite --remove` of `pg-backups`, `media-private` and `media-public` every ten minutes, each
under its own prefix. **Not** MinIO's server-side replication, which this ADR first assumed: `mc replicate`
targets only another MinIO deployment, and MinIO's docs point at `mc mirror` for AWS S3 (TASK-235).
`configure-offsite.sh` writes the keys of the backup-only IAM user (no `s3:DeleteObjectVersion`, so a
removal is a delete marker the 30-day noncurrent rule expires) into the `offsite-target` Secret.

### 4. The 2026-11-05 lesson applies harder to one host

On three servers the incident degraded the site; **on one it would have taken everything down.** So:

- `unattended-upgrade` downloads only (TASK-232's apt file, written by `01-harden-vps.sh`). Updates are
  applied in a **weekly announced window** by `jeiger-node-patch.sh` with a reboot: about 3–5 minutes of
  planned downtime a week, instead of an unplanned systemd re-exec.
- **Alerting does not live only on the host it watches.** A Route 53 health check on
  `https://api.jeiger.com/api/v1/health/ready` (management account) and the EC2 status-check alarm (workload
  account) each notify an SNS topic in their own account that emails the owner and posts to the existing
  Telegram chat; Alertmanager's `Watchdog` stays as the in-cluster signal.
- One host is one way in, so TASK-232's `KUBE_API_SERVERS` list holds one entry.

### 5. Access and network

- Security group: **80, 443 and 6443 from anywhere** (6443 per ADR-046 §3: GitHub-hosted runners have no
  stable egress addresses; the API is defended by anonymous auth off and the repository-pinned OIDC
  authenticator, installed by `07-ci-access.sh` exactly as on Contabo). Nothing else inbound.
- **Shell access through AWS Systems Manager Session Manager, port 22 closed** — no inbound port, no
  home-IP allow-list to drift, every session logged. This replaces q185's "22 open to the world, keys only"
  for this host **pending the owner's confirmation (q1346)**; until then 22 may be opened keys-only with
  fail2ban as q185 decided.
- One **Elastic IP**; every public name (`jeiger.com`, `www`, `api`, `business`, `admin`, `game`,
  `k8s.jeiger.com`) carries it as its only A record. Cloudflare stays the DNS provider, grey cloud.

### 6. What is not moving

The two CI boxes (`jeiger-ci`, `jeiger-ci-b`) stay on Contabo; CI is not production and its outage blocks
nothing (`ci.yml` gates nothing since 2026-10-31). The Contabo prod servers are kept read-only for 7 days
after the cut as the rollback path, then cancelled. There is no staging environment (owner, 2026-10-31).

## Consequences

- **Single point of failure, accepted.** A host fault costs ~5–15 minutes (automatic recovery); an AZ loss
  ~30–60 minutes and up to an hour of Cassandra writes; weekly patching ~5 minutes. The upgrade path, if that
  ever costs too much, is PostgreSQL to RDS Multi-AZ first, since it holds the transactional truth.
- **No more quorum failures:** no Sentinel TILT, no Cassandra hint backlog, no StatefulSet stuck
  `Terminating` on an unreachable node.
- **Cost in `us-east-2`, development phase (`r7i.xlarge`) ~$256–306 a month on demand** (instance $0.2646/h
  ≈ $193; gp3 240 GB at $0.08 ≈ $19; the rest as below, $44–94 — the ~$230–250 first written here left them
  out; the $300 budget alert sits at the top of that range). **At `r7i.2xlarge`, ~$470–520 on demand, ~$340–390
  with a 1-year Compute Savings Plan** bought after two to four weeks of stable running (instance $0.5292/h
  ≈ $386 → ~$255 committed; gp3 460 GB at $0.08 ≈ $37; snapshots ~$10–25; S3 in Virginia ~$10–20; Elastic IP ~$4; egress beyond 100 GB ~$0.09/GB, about
  $15–40; health check and alarms ~$5). These are list prices from third-party
  aggregators on 2026-11-10 and are confirmed in the AWS Pricing Calculator before the commitment.
- **Japanese users' data is stored in the US.** Japan's APPI requires cross-border transfers to be disclosed
  (and, for some, consented to); the privacy policy and the legal pages say where data lives before the
  cut. That is the owner's and counsel's call, recorded here so it is not missed.
- **PDD §16** carries a pointer here; the "(Contabo VPS)" line and its replica counts are superseded.
- **TASK-232's items 2–4** (DNS across servers, two Prometheus replicas, spread checks) become moot on one
  node; items 1, 3's Watchdog and 5 carry over.
- **Unverified until TASK-235 proves it on the instance:** the API's reads and writes against Cassandra at
  RF=1, OpenSearch single-node with the current index templates, and the CNPG restore from the Contabo
  backup into the new cluster.
