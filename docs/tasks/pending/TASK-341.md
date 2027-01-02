- [ ] TASK-341 · OPS (PDD §16, ADR-178 §1 §3) · **Production moves from `r7i.xlarge` to `r7i.large` (2 vCPU / 16 GiB), and EBS snapshots go from hourly to daily ×3** (owner, 2027-01-01, after a $239.10 December bill of which $196.86 was the instance and $17.87 the snapshots).
- **Acceptance:**
  - Every namespace's requests fit a 2 vCPU / 16 GiB node, with a release adding no pod (`global.rollout`: `maxSurge: 0, maxUnavailable: 1` in prod).
  - The trimmed store settings are applied on the host and every store is healthy; the instance is `r7i.large`; the site answers and a release deploys green.
  - A daily snapshot exists after the first 18:00 UTC run, and no more than three are kept.
  - Lint and typecheck clean locally; tests on CI.

Part: Part G

**State (2027-01-01):** snapshots done in the console; the repo change is built; nothing is applied on the host and the instance is still `r7i.xlarge`.

- Done in the AWS console (workload account, Ohio): DLM `policy-06b6aa0e6074320a3` is one schedule, daily 18:00 UTC, keep 3; 103 old snapshots deleted, the three newest kept until the first daily run.
- Measured on the host before the change: 12.1 GiB in use of 31.5, load average 0.7 of 4, node requests 3545m CPU and 19038 Mi; data disk 149 of 196 GB.
- Built: `global.rollout` in the chart (prod replaces pods in place); app requests 0.42 CPU / 3.3 GiB; stores 0.54 CPU / 6.6 GiB (PostgreSQL 1 GiB, Cassandra 2 GiB heap 1 GiB, OpenSearch 1.5 GiB heap 768 MiB, Redis 768 MiB, MinIO 1 GiB); observability and add-on CPU requests lowered. Budget: ~1.85 CPU and ~13.6 GiB of requests.
- Open: apply the data plane, observability and add-on values on the host; release the chart; stop, change type, start; confirm allocatable memory and the first daily snapshot.
