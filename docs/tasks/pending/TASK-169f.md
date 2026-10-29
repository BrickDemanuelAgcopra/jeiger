- [ ] TASK-169f · PDD §5.1 (Redis) · **Redis's front proxy and metrics sidecar get the CPU they kept being throttled for** (prod operator, 2026-10-29, F2 of the item-4 ruling). No PRD ID covers the data plane's sizing; TASK-108r (Sentinel 100m → 500m) and TASK-108z (Cassandra jmx-exporter) are the same kind of change.
  - **Why:** the cgroup `cpu.stat` counters on each node, over 10 days to 2026-10-29:
    - `redis-haproxy` (limit 200m) was throttled in about 23 % of its CFS periods on every node, and its liveness and readiness probes timed out (cluster events). Every Redis command from api-core goes through it.
    - `redis-exporter` (limit 100m) was throttled in about 90 % of its periods, so its own readiness probe on `/metrics` timed out.
    - api-core logged Redis readiness failures 4 times in 5 h. The underlying host stalls are provider-side (F3); this removes the part we cause ourselves.
  - **Change:**
    - `infra/k8s/data/base/redis/haproxy.yaml`: the proxy container's CPU limit goes from 200m to 500m. Its init container stays at 200m.
    - `infra/k8s/data/base/redis/statefulset.yaml`: `redis-exporter`'s CPU limit goes from 100m to 250m.
    - Requests are unchanged (25m and 10m), so scheduling and `requests.cpu` are unaffected. Neither overlay patches these two containers, so the change applies to staging and prod alike.
    - `10-quotas.yaml` records the new peaks, and `data-plane-quota.test.ts` checks them: `limits.cpu` 21.2 → 22.55 of 24 (staging-data) and 28.2 → 29.55 of 32 (prod-data). That is +0.9 for 2 haproxy replicas plus one surge pod, and +0.45 for 3 exporters. No ceiling moves.
  - **Proof:**
    - `kubectl kustomize` of both overlays renders `haproxy` at 500m, `render-config` at 200m and `redis-exporter` at 250m, with 2 and 3 replicas.
    - The PR's CI run (`data-plane-quota.test.ts`) is the test evidence.
    - After merge: a DRAFT block for the prod operator's ack. Read-only R (current limits, pod and restart counts, cgroup throttled ratio), then staging apply and verify, then prod apply and verify. Verify means all Redis pods Ready, haproxy serving, the Sentinel master unchanged, and api-core with 0 Redis readiness failures for 15 min. One environment at a time, never during a `v*` deploy, the Telnyx V2a re-test or box A Step 3'.

Part: Part G
