- [ ] TASK-235 · OPS (PDD §16, ADR-178, ADR-046, PRD §12 q191 q1346) · **Production moves to one AWS EC2 instance in Ohio (`us-east-2`)** (owner, 2026-11-10; Ohio 2026-11-11, ADR-178 §1).
  - **Why:** three Contabo VPS gave quorum fragility, a provider-slow disk (jeiger-2) and the 2026-11-05 incident (TASK-232) without automatic recovery or snapshots. ADR-178 records the decision, the sizing and the cost.
  - **Owner (console, `docs/ops/AWS-SETUP.md`):** steps 0–10 — the `JeigerOrgAdmin` role into the workload account (done), MFA and budgets, vCPU quota (16 requested), the Virginia off-site bucket in the management account, the backup-only IAM user, the instance role, the security group, `r7i.xlarge` (development phase) with a 200 GiB gp3 data volume, the Elastic IP, hourly snapshots, and alerts from Route 53 and CloudWatch.
  - **Scope (repo, mine):**
    1. **Single-node values:** a prod overlay with every deployable at 1 replica, `maxSurge: 1` / `maxUnavailable: 0`, PDBs off, spread/anti-affinity removed, HPA/KEDA floors at 1; Prometheus and Alertmanager back to 1 (TASK-232 item 3). Development-phase memory for `r7i.xlarge` (ADR-178 §1): Cassandra 3 GiB (heap 1.5), OpenSearch 2 GiB (heap 1), PostgreSQL 2 GiB, Prometheus 1.5 GiB, everything summed under ~28 GiB with one surge pod per app. Snapshot and `verify.sh` regenerated.
    2. **Data overlay:** CNPG `instances: 1`, anti-affinity `preferred`; Cassandra one node, keyspaces `{'dc1': 1}` in `roles-keyspaces.cql` and `03-verify.sh`; Redis one node without Sentinel and `REDIS_URL` on its Service (`redis-haproxy` removed); OpenSearch `discovery.type: single-node`, index replicas 0; MinIO unchanged; quota sized for one host.
    3. **Bootstrap:** `01-harden-vps.sh` EC2 mode (security group instead of UFW, apt download-only, no SSH rules when q1346 holds); `02-install-k3s.sh` single-server mode with `--tls-san k8s.jeiger.com,<EIP>`; `/var/lib/rancher` on the data volume; 07 unchanged.
    4. **Backups:** `configure-offsite.sh` against `https://s3.us-east-1.amazonaws.com` (bucket `jeiger-prod-offsite-virginia`); a second rule mirroring the media bucket.
    5. **Alerting:** a Lambda in the workload account (Ohio) posting both SNS topics (`jeiger-prod-alerts`, workload; `jeiger-prod-health`, management) to the existing Telegram chat; Alertmanager `Watchdog` to it.
    6. **Release:** `KUBE_API_SERVERS` → the Elastic IP; `docs/RELEASE.md` and `NODE-DOWN.md` for one host; a restore runbook (snapshot → new volume in another AZ).
  - **Repo progress (2026-11-12):** 1–3 done (`0324292d`, `735debb2`, `39d84ab6`, `a5787972`, cutover script `622c0c17`).
    4 done as an `mc mirror` CronJob (`offsite-mirror`, every 10 min, pg-backups + both media buckets) — MinIO's
    `mc replicate` only targets MinIO, so the replication design could never reach S3 (`a432f493`). 5 done as stack
    `jeiger-alert-relay` (`infra/aws/jeiger-alert-relay.yaml`) + Watchdog route via sealed `watchdog-url` (`2bfd3885`).
    6: `KUBE_*` variable changes in `docs/RELEASE.md`, `NODE-DOWN.md` for one host, `RESTORE-EC2.md`, k3s
    `--node-name=jeiger-prod-1`. Rehearsal step 1 restores PostgreSQL with `cutover-from-contabo.sh postgres`:
    no off-site backup ever existed on Contabo.
  - **Cutover (announced 30–60 min window):**
    1. Rehearse: bootstrap, restore PostgreSQL from the existing off-site backup, run `smoke.sh` against the new host by IP.
    2. A day before: Cloudflare TTL 60 s on every name; no tags.
    3. Window: maintenance on, BullMQ drained; final PostgreSQL backup/restore; Cassandra `nodetool snapshot` + `sstableloader` at RF=1; `mc mirror` the MinIO buckets; reindex OpenSearch with the indexer; Redis starts empty.
    4. DNS: every name → the Elastic IP only; `k8s.jeiger.com` too. Smoke, then tag a release through `deploy.yml`.
    5. Contabo prod servers read-only for 7 days as the rollback, then cancelled. The CI boxes stay.
  - **Acceptance:**
    - `smoke.sh` green on the new host, and one `v*` tag deployed by `deploy.yml` end to end.
    - Row counts match between old and new for PostgreSQL's top tables and the Cassandra tables (`swipe_actions`, `messages`, `rps_game_log`, `user_audit_trail`, `feed_impressions`).
    - Stopping the instance on purpose sends an email and a Telegram alert within 5 minutes; a restore from an hourly snapshot into another `us-east-2` AZ boots and passes `03-verify.sh`.
    - `configure-offsite.sh prod --status` shows replication to Virginia with lag under 15 minutes.
  - **Before the cut (owner):** the privacy policy says Japanese users' data is stored in the US (APPI, ADR-178 Consequences).
  - **Writes are the owner's** (AWS console, server commands, DNS). Reads, drafts and repo changes are mine.

Part: Part G
