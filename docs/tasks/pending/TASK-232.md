- [ ] TASK-232 · OPS (PDD §16, ADR-046) · **One server down must not be a silent, four-day outage or block a release** (owner, 2026-11-09).
  - **What happened:**
    - **06:59 CET, 2026-11-05:** on jeiger-1 (84.247.158.100), `unattended-upgrade` installed `libpcre2-8-0`, and systemd re-executed itself.
    - **06:59:53:** systemd stopped SSH, journald, networkd and other core services without rebooting. Apt carried on (its history shows another package at 07:00:37).
    - **08:31:** k3s's kubelet stopped posting status, and the node stayed NotReady until the owner rebooted it on 2026-11-09 at 02:35 CET.
    - **Effects:**
      - Stateless apps moved to jeiger-2/3, and the site stayed up.
      - Cassandra, Redis and OpenSearch each ran on 2 of 3 copies. Their pods on jeiger-1 stayed `Terminating`, because Kubernetes does not move a StatefulSet pod off an unreachable node.
      - `redis-haproxy` was left short. api-core lost Redis (`ECONNREFUSED`/`EPIPE`), failed liveness, restarted (11 times in 13 h on one pod) and was autoscaled to its maximum of 12.
      - Prometheus and Alertmanager had one copy each, on jeiger-1, so no alert fired.
      - The v0.7.29 deploy (run `42540685033`) failed at login: `k8s.jeiger.com` resolves to jeiger-1 only, whose API server took connections but never answered an authenticated request.
  - **Scope:**
    1. **OS updates without an outage.**
       - Stop `unattended-upgrade` applying packages on the three app nodes. Security updates are downloaded only.
       - Apply them one node at a time, with each node drained first and uncordoned after: kured, or a drain-upgrade-reboot runbook script.
       - Same check on the two CI boxes.
    2. **No single way in.**
       - `k8s.jeiger.com`, `jeiger.com` and `api.jeiger.com` must reach every healthy node: multiple A records with health checks, or a Cloudflare load balancer.
       - Update the `KUBE_API_SERVER` variable if the name changes.
       - Confirm the k3s TLS SANs cover the name on all three servers.
    3. **Alerting that survives a node.**
       - Run Prometheus and Alertmanager with two replicas on different nodes (anti-affinity), or failing that, keep them off any single node's fate.
       - Alert on `KubeNodeNotReady`, StatefulSet replicas below desired, and api-core restarts.
       - Add an outside dead-man's switch: Alertmanager's `Watchdog` to an external heartbeat that messages Telegram when it stops.
    4. **Copies.**
       - web-admin and the indexer each get a second replica where safe.
       - Check that every PDB and anti-affinity rule really spreads copies across the three nodes.
    5. **Runbook: a node is down.**
       - How to tell, and what is safe to force-delete.
       - What to check after it returns: StatefulSets at full replicas, `redis-haproxy` ready, api-core restarts flat, `pg-jeiger` healthy.
       - When to re-run a blocked deploy.
  - **Acceptance:**
    - With one app node stopped on purpose, in an announced window:
      - A Telegram alert arrives within 10 minutes.
      - The site, the API and a deploy still succeed.
      - No StatefulSet stays below full replicas once the node returns.
    - A security update is applied to all three nodes in sequence with no failed health check.
  - **Writes are the owner's** (node and cluster changes, DNS). Reads, drafts and repo changes are mine.

Part: Part G
