- [ ] TASK-341 · OPS (PDD §16, ADR-178 §1 §3) · **Production moves from `r7i.xlarge` to `r7i.large` (2 vCPU / 16 GiB), and EBS snapshots go from hourly to weekly ×1** (owner, 2027-01-01; weekly instead of daily ×3 on 2027-01-02, to be revisited when fully operational; after a $239.10 December bill of which $196.86 was the instance and $17.87 the snapshots).
- **Acceptance:**
  - Every namespace's requests fit a 2 vCPU / 16 GiB node, with a release adding no pod (`global.rollout`: `maxSurge: 0, maxUnavailable: 1` in prod).
  - The trimmed store settings are applied on the host and every store is healthy; the instance is `r7i.large`; the site answers and a release deploys green.
  - A weekly snapshot exists after the first Saturday 18:00 UTC run, and only the newest is kept (one snapshot per volume).
  - Lint and typecheck clean locally; tests on CI.

Part: Part G

**State (2027-01-02 04:35 UTC):** the instance is `r7i.large` and serving; open only for the first weekly snapshot.

- AWS console (workload account, Ohio): DLM `policy-06b6aa0e6074320a3` is one schedule `weekly`, Saturday 18:00 UTC, keep 1 (owner, 2027-01-02: each run replaces the one before; daily ×3 on 2027-01-01 and weekly ×2 earlier on 2027-01-02 never ran); 104 old snapshots deleted (`snap-088a69ef2b92ec649` on 2027-01-02), the 19:14 pair of 2027-01-01 kept until the first weekly run (every old snapshot carried the `hourly` tag; none was tagged `daily`).
- Before: 12.1 GiB in use of 31.5, load 0.7 of 4, node requests 3545m CPU and 19038 Mi.
- Commits `90e7ecaa`, `876046ae`, `cefe08fe` (sizing, init-container CPU, the restore test) and `635e58ea` (ws and js-yaml advisories, CI run 53241177170 green); released as `v0.7.146` (deploy run 53244506227 green).
- Host, as root from `/root/jeiger`: `02-deploy.sh prod --allow-unheld-roll`, `01-install.sh prod` (observability), `04-install-addons.sh`, `HOST_MODE=ec2 03-apply-cluster-config.sh`, `HOST_MODE=ec2 06-verify.sh` — all exit 0. Run without `HOST_MODE=ec2` once by mistake, `03-apply-cluster-config.sh` put CoreDNS back to three replicas; the second run restored one.
- Resize: stop issued about 04:03 UTC, type changed, started 04:08; web answered 04:10:57 and `/api/v1/health/ready` 04:12:38 — about 9.5 minutes down.
- After, measured on the host: 2 CPUs, 15702 Mi allocatable; requests 1845m CPU and 14430 Mi at one replica each; 9.1–10.0 GiB in use; `03-verify.sh prod` PASS 71 FAIL 0, restore test included.
- Found on the way: a pod is charged max(containers, largest init container), so OpenSearch's `configfile` init container (namespace default 250m) and the restore pod's Barman sidecar (default 100m) had to come down through the LimitRange defaults; at boot every autoscaler asked for a second replica and two stayed Pending until load fell.
- Open: a snapshot from the weekly schedule after 18:00 UTC on Saturday 2027-01-02, and only that one kept; the hand-kept pair of 2027-01-01 (`snap-09e0786bf2ffc56f5`, `snap-0489de1f64461be3d`) carries the old `hourly` tag and is deleted by hand once it exists (owner, 2027-01-02). About 0.15 CPU is unreserved, so an autoscaler's second replica can stay Pending while a CronJob runs.
