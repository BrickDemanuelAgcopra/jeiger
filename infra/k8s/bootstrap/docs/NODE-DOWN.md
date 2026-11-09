# A server is down

TASK-232 · written from the 2026-11-05 → 11-09 incident, when jeiger-1 sat half-alive
for four days and nothing said so.

Reads are safe to run any time. **Writes** are marked, and are the owner's.

## How you find out

- Telegram: `KubeNodeNotReady`, `KubeStatefulSetReplicasMismatch`,
  `KubePodCrashLooping`. Since TASK-232 two Prometheus and two Alertmanager replicas run
  on different servers, so losing one server no longer silences them.
- A deploy that fails at "Cluster credentials from the GitHub OIDC token". Since
  TASK-232 it tries every server in `KUBE_API_SERVERS`. If all of them fail, the cause
  is RBAC or the token issuer, not one server.

## 1. Look, from a healthy server

`k8s.jeiger.com` and the local reader kubeconfig point at jeiger-1, so read through
another node:

```
ssh brick@84.247.158.99 'sudo k3s kubectl get nodes'
ssh brick@84.247.158.99 'sudo k3s kubectl get sts -A'                        # every set at full count?
ssh brick@84.247.158.99 'sudo k3s kubectl get pods -A | grep -v -e Running -e Completed'
ssh brick@84.247.158.99 'sudo k3s kubectl -n prod get deploy api-core'       # 12/12 = it is struggling
```

The public site is in DNS for all three servers (`docs/DNS.md`), so it stays up on
the other two. Expect it to be slower.

## 2. What Kubernetes does and does not do by itself

- Pods of a Deployment (api-core, the web apps, workers) are recreated on the other
  servers after about 5 minutes.
- **A StatefulSet pod (Redis, Cassandra, OpenSearch, Postgres, Prometheus,
  Alertmanager) on the lost server is NOT moved.** It shows `Terminating` and its set
  runs one short. Moving it would risk two copies writing the same data. The data is
  safe while the others hold quorum.
- A server that is "up" but sick (it answers ping, SSH is refused, its kubelet has
  stopped) is the same case. That was 2026-11-05: systemd re-executed during an
  `unattended-upgrade` and stopped core services without rebooting.

## 3. Bring it back (owner)

1. Reboot it from the Contabo panel (**write**). SSH will be refused, so there is no
   other way in.
2. Wait for `Ready` (`get nodes`), usually 2 minutes after boot.
3. The stuck `Terminating` pods clear by themselves within a few minutes. Their sets
   should return to full count.

Find out why it died:

```
ssh brick@<it> 'sudo journalctl --list-boots | tail -3'
ssh brick@<it> 'sudo journalctl -b -1 -n 40 --no-pager'
```

The last lines of the previous boot say whether it was a shutdown, OOM or a kernel
problem.

## 4. Check what did not heal

- **Redis.** Ask a sentinel (no password needed):

  ```
  sudo k3s kubectl -n prod-data exec redis-2 -c sentinel -- redis-cli -p 26379 SENTINEL replicas jeiger
  ```

  Every replica should show `flags slave` and `master-link-status ok`. If a replica
  crash-loops with `Bad file format reading the append only file`, its on-disk journal
  was cut off. If it is a **replica** (`get-master-addr-by-name` names another pod), it
  is safe to rebuild from the primary (**write**):

  ```
  sudo k3s kubectl -n prod-data delete pvc data-redis-<n> --wait=false
  sudo k3s kubectl -n prod-data delete pod redis-<n>
  ```

  The old volume is kept, because `jeiger-data` uses `Retain`. Never do this to the
  primary.

- **api-core** should fall back to 3 replicas within about 15 minutes. If it stays at
  12 with restarts, read a pod's previous log for `ECONNREFUSED`/`EPIPE` on Redis.
- **Workers** (api-worker, notification-worker, indexer) scale up on queue backlog
  and down when the queues read 0 (`get hpa -n prod`).
- **The server is nearly empty.** Kubernetes does not move running pods back. That is
  fine, and they spread out again over the next deploys.

## 5. A release that was blocked

Re-run only the failed job once the cluster is whole. The images are already built:

```
gh run rerun <deploy run id> --failed
```

## Patching (TASK-232)

apt only downloads now. `jeiger-node-patch` applies security updates on each server's
own weekday (jeiger-1 Tuesday, jeiger-2 Wednesday, jeiger-3 Thursday, 08:00 UTC):

1. It skips the week unless the cluster is whole.
2. It takes the lock (`kube-system/jeiger-node-patch-lock`).
3. It drains the server, patches it and reboots.
4. It uncordons the server and waits for every StatefulSet.
5. It releases the lock.

If the cluster is not whole 45 minutes after the reboot, the lock is **kept** so no
other server patches. Fix the cluster, then release the lock (**write**):

```
sudo k3s kubectl -n kube-system delete configmap jeiger-node-patch-lock
```

To check: `sudo jeiger-node-patch --check` and
`journalctl -u jeiger-node-patch -u jeiger-node-patch-resume`.
