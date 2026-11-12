# Data stores — day-two operations

What to do when one of the five stores in `<env>-data` needs attention. Point-in-
time recovery has its own document (`PITR.md`); this is everything else.

> **Production is one host (ADR-178, TASK-235).** `prod-data` runs one PostgreSQL
> instance (no standby, so no failover and no `pg_stat_replication` rows), one
> Cassandra node at RF=1 (repair suspended: there is nothing to reconcile), one
> Redis with no Sentinel and no `redis-haproxy` (the `redis` Service selects
> `redis-0` directly), and one OpenSearch node (`discovery.type: single-node`,
> `cluster.default_number_of_replicas: 0`). The failover, quorum, proxy and
> "one node at a time" procedures below describe staging's three-node layout and
> do not apply to `prod-data`; there, a store restart is an outage of that store
> for as long as it takes to start, and recovery is ADR-178 §3 (EC2 recovery,
> EBS snapshots, the off-host WAL archive).

Every command assumes:

```sh
export KUBECONFIG=...          # the cluster you mean, checked with `kubectl config current-context`
NS=staging-data                # or prod-data
```

---

## What this backup is NOT

Read this before trusting anything below.

**The PostgreSQL archive currently lives on the same cluster as the database.**
MinIO runs in `<env>-data`, on `local-path` volumes, on the same Contabo hosts.
That is a real backup against the failure modes that actually happen most often
— a bad migration, a `DELETE` without a `WHERE`, a dropped table, a corrupted
page — and it is **not a disaster-recovery plan**. A fire, a provider account
suspension, or an attacker with cluster-admin takes the database and the backups
together.

What closes that gap is the **`offsite-mirror` CronJob** (ADR-178 §3, TASK-235):
every ten minutes, `mc mirror --overwrite --remove` of `pg-backups`,
`media-private` and `media-public` into the S3 bucket
`jeiger-prod-offsite-virginia` (management account, N. Virginia), a prefix per
bucket. It is the only pod in the data namespace carrying
`jeiger.com/egress-internet: "true"`, so the databases — and MinIO — have no
route out. `configure-offsite.sh <env>` writes its target (keys at hidden
prompts, into the `offsite-target` Secret; `docs/ops/AWS-SETUP.md` step 11.4) and
runs the first copy; `configure-offsite.sh <env> --status` shows the last good
copy and fails when it is more than 15 minutes old. Until the Secret exists,
each run logs "not configured" and succeeds.

Why not MinIO's own bucket replication, which this section used to describe:
`mc replicate` only targets another MinIO deployment; for AWS S3 the MinIO docs
point at `mc mirror`.

**The off-site copy does not protect against a cluster-admin.** The keys are in
the `offsite-target` Secret, so anyone who can read Secrets in `<env>-data` can
read keys that write to the remote bucket. What the copy covers is the loss of
the host or the workload account. Two things narrow the rest:

- The IAM user `jeiger-offsite` has `s3:DeleteObject` but **not**
  `s3:DeleteObjectVersion`. On the versioned bucket a delete — `--remove`
  following a local retention expiry, or an attacker with the keys — is a
  delete marker: it hides a version and destroys nothing. Retention is the
  bucket's own lifecycle rule (noncurrent versions deleted after 30 days).
- The job refuses to mirror an **empty** source bucket, so a fresh or wiped
  MinIO cannot hide everything off-site through `--remove`.

Rotate the key in IAM (management account) if cluster-admin is ever suspected to
be compromised: delete the Secret, re-run `configure-offsite.sh`.

**Until that is configured, `03-verify.sh` proving the restore works proves the
archive is intact, not that it is safe.** The distinction is worth keeping sharp:
a nightly restore that passes for a year says nothing about the day the cluster
is gone.

**Production, 2026-10-12 (TASK-096c):** `03-verify.sh prod` passed 68/0 on the
three-node cluster, the restore included (`evidence/acceptance-prod.txt`). That
proves the archive restores — on the same hosts. Off-cluster copying was not
configured on Contabo; on the EC2 host it is `configure-offsite.sh prod` (TASK-235).

**The Cassandra snapshots have the same shape, only more so.** `nodetool
snapshot` makes hard links to the current SSTables _on the same volume_. It
protects against a `TRUNCATE` or a dropped table and against nothing else — it
is not a copy, and losing the node loses the snapshot with it. Cassandra's data
is the high-write time series (PDD §5.1); the transactional truth is PostgreSQL,
which is why the effort went there.

---

## PostgreSQL

### State at a glance

```sh
kubectl -n $NS get cluster pg-jeiger -o wide
kubectl -n $NS get pods -l cnpg.io/cluster=pg-jeiger -L cnpg.io/instanceRole
kubectl -n $NS describe cluster pg-jeiger | sed -n '/^Events:/,$p'
```

### Is replication healthy?

```sh
PRIMARY=$(kubectl -n $NS get pods -l cnpg.io/cluster=pg-jeiger,cnpg.io/instanceRole=primary \
            -o jsonpath='{.items[0].metadata.name}')
kubectl -n $NS exec "$PRIMARY" -c postgres -- psql -c \
  'SELECT application_name, state, sync_state, write_lag, replay_lag FROM pg_stat_replication;'
```

`state = streaming` is the answer you want. A standby that is `catchup` is
replaying from the archive and will get there; one that is absent is not
connected at all.

The same numbers as metrics, which is what P40's dashboard reads:

```sh
kubectl get --raw "/api/v1/namespaces/$NS/pods/$PRIMARY:9187/proxy/metrics" | grep '^cnpg_pg_replication'
```

If `cnpg_errors_total` appears, a collector is failing and the dashboard will be
**empty rather than wrong** — see the note in `base/postgres/bootstrap.sql` about
`pg_monitor`.

### Failover, planned

CloudNativePG promotes automatically when the primary is lost. To move it on
purpose — draining a host, say:

```sh
kubectl -n $NS annotate cluster pg-jeiger "cnpg.io/restartedAt=$(date -u +%FT%TZ)" --overwrite
```

That rolls the replicas first and then switches over, which is a few seconds of
write downtime rather than a restart of the instance serving traffic.

### Take a backup now

```sh
./04-backup-now.sh staging
```

Before any migration, any manual data fix, and any upgrade. It creates the same
kind of `Backup` object the nightly schedule does, so it participates in the same
retention policy.

### Backups are failing

The two halves fail independently and the difference matters:

```sh
# WAL archiving — continuous
kubectl -n $NS exec "$PRIMARY" -c postgres -- psql -c 'SELECT * FROM pg_stat_archiver;'
# Base backups — nightly
kubectl -n $NS get backups -o custom-columns='NAME:.metadata.name,PHASE:.status.phase,ERROR:.status.error'
# The archiver's own log
kubectl -n $NS logs "$PRIMARY" -c plugin-barman-cloud --tail=100
```

`archived_count` climbing while base backups fail is the **worst** shape: the
cluster looks backed up and restores nothing, because WAL with no base backup
under it replays onto nothing. It is what the nightly restore-verify exists to
catch. One known cause, already fixed and documented in
`base/postgres/objectstore.yaml`: the barman sidecar OOM-killed at a memory limit
that was fine for a 16 MB segment and far too small for a whole data directory.

A rising `failed_count` with `pg_wal` growing is an emergency in slow motion: the
primary stops when its WAL volume fills. Check MinIO's disk first.

### Did last night's backup actually restore?

That runs by itself at 04:00 in `<env>-restore`. To see the result, or to run it
now:

```sh
kubectl -n staging-restore get jobs
kubectl -n staging-restore logs job/<the newest> | tail -40    # the row counts

kubectl -n staging-restore create job "verify-$(date +%H%M%S)" --from=cronjob/backup-verify
```

`staging-restore` holding a Cluster or a PVC when nothing is running means a run
did not clean up, which means it did not finish.

### A PVC was deleted by mistake

`jeiger-data` is `reclaimPolicy: Retain`, so the PersistentVolume survives in
`Released` state with the data still on the node. Recovering it:

```sh
kubectl get pv | grep Released                       # find it; note the node in .spec.nodeAffinity
kubectl patch pv <pv> -p '{"spec":{"claimRef":null}}' # make it Available again
# then recreate the PVC with the same name and the volumeName set to <pv>
```

This is the reason the class exists rather than using k3s's `local-path`
directly, whose `Delete` policy would have erased the directory.

---

## Cassandra

### Ring health

```sh
kubectl -n $NS exec cassandra-0 -c cassandra -- nodetool status
kubectl -n $NS exec cassandra-0 -c cassandra -- nodetool info
```

Three `UN` lines is healthy. `DN` is a node the ring cannot see; `UJ` is one
joining.

### Repair — the one that is not optional

The weekly `cassandra-repair` CronJob runs `nodetool repair -pr -full` over every
node on Sunday at 03:00. **If it has not run within `gc_grace_seconds` (10 days),
deleted rows can come back**: a replica that missed a delete and was never
repaired re-propagates the row once the tombstone has been compacted away. On
`user_audit_trail` or a block record that is a correctness bug that looks like a
ghost.

```sh
kubectl -n $NS get cronjob cassandra-repair
kubectl -n $NS get jobs -l app.kubernetes.io/name=cassandra
kubectl -n $NS create job "repair-$(date +%H%M%S)" --from=cronjob/cassandra-repair
```

### Snapshots

```sh
kubectl -n $NS exec cassandra-0 -c cassandra -- nodetool listsnapshots
kubectl -n $NS create job "snap-$(date +%H%M%S)" --from=cronjob/cassandra-snapshot
```

The CronJob snapshots every node it can reach and exits 1 at the end, naming the
nodes it missed (TASK-108q). One node mid-restart (`Failed to connect to
'127.0.0.1:7199'`) no longer costs the other two their snapshot. Until TASK-108q
its pod lookup also matched the maintenance Job pods, so every run snapshotted
all three nodes and then failed on its own pod. Prod-data's log, 2026-10-14:
`error: cannot exec into a container in a completed pod; current phase is Failed`.
`cassandra-repair` behaves the same way.

**`There are no snapshots` is not a failure** on a node whose keyspaces hold no
data. `nodetool snapshot` of an empty keyspace writes nothing to list, which is
what prod-data shows before launch. A failure is a non-zero exit, or `no
snapshot on: …` in the Job's log.

Restoring one: stop the node, replace the table's data directory with the
snapshot's hard links, start it, and `nodetool refresh`. Do it on one node at a
time — with RF=3 the ring stays available — and read the Apache documentation
for the exact sequence before starting, because the order of `truncate` and
`refresh` matters.

### Rolling a change through the nodes, one at a time (TASK-108q)

The StatefulSet is `RollingUpdate` with `OrderedReady`, so a plain apply rolls
all three nodes back to back, gated only on each pod turning Ready
(`statusbinary` running). That is weaker than "the ring is whole again", and
two nodes down at once is an outage (RF=3, `LOCAL_QUORUM`). For a change that
restarts Cassandra, hold the roll with a `partition`, apply, then release it one
ordinal at a time and wait for three `UN` lines between pods.

This was proven on k3s v1.36.4 (2026-10-14). A server-side apply with
`--force-conflicts --field-manager=jeiger-data` (what `02-deploy.sh` runs) keeps
a `partition` set by `kubectl patch`, rolls nothing, and
`rollout status` returns at once. Each lower partition then rolls exactly one
pod, highest ordinal first.

On `jeiger-1`, as `brick`. There is no clone of your own, so export the files from
the prod operator's clone, which is only read. Export **the merge commit the PR
names**, not whatever `main` is when you run it, so what you apply is what was
reviewed:

```sh
k() { sudo k3s kubectl "$@"; }
NS=staging-data
SHA=<the merge commit the PR comment names>
sudo -u claude-ops git -C /home/claude-ops/jeiger fetch -q origin main
sudo -u claude-ops git -C /home/claude-ops/jeiger merge-base --is-ancestor "$SHA" origin/main && echo "on main: $SHA"
rm -rf ~/jeiger-data && mkdir ~/jeiger-data
sudo -u claude-ops git -C /home/claude-ops/jeiger archive "$SHA" infra/k8s | tar -x -C ~/jeiger-data

# 0. Read what this apply will change across ALL of infra/k8s/data, against
#    the namespace's stamp (§ "Before any 02-deploy.sh"). STOP if anything
#    outside this store moved (other stores' manifests, values/, versions.env):
#    that is a separate, reviewed apply. Every 02-deploy.sh below carries
#    --skip-opensearch, because step 5 (the OpenSearch Helm upgrade) runs
#    BEFORE --no-wait returns — on 2026-10-15 it rolled OpenSearch mid-roll.
#    If the change also moves the namespace's ResourceQuota (10-quotas.yaml),
#    apply that object first; the PR names it.

# 1. Hold the roll before anything changes the pod template.
k -n $NS patch sts cassandra --type merge -p '{"spec":{"updateStrategy":{"rollingUpdate":{"partition":3}}}}'

# 2. Apply WITHOUT waiting. 02-deploy.sh finds the cluster through
#    /etc/rancher/k3s/k3s.yaml as root. Without --no-wait it blocks on
#    cassandra-init, which needs a whole ring — up to 40 minutes against one
#    that is flapping, which is the ring this procedure exists to fix.
cd ~/jeiger-data/infra/k8s/data && sudo ./02-deploy.sh staging --no-wait --skip-opensearch

# 3. Release one node at a time; wait for 3x UN before the next.
for o in 2 1 0; do
  k -n $NS patch sts cassandra --type merge -p "$(printf '{"spec":{"updateStrategy":{"rollingUpdate":{"partition":%d}}}}' "$o")"
  k -n $NS rollout status sts/cassandra --timeout=30m
  until [ "$(k -n $NS exec "cassandra-$o" -c cassandra -- nodetool status 2>/dev/null | grep -c '^UN')" = 3 ]; do
    sleep 15
  done
  echo "cassandra-$o rolled; ring is 3x UN"
done
```

Then run the full deploy once more, now that the ring is whole, so that it
waits for every store and provisioning Job and reports what it saw:

```sh
cd ~/jeiger-data/infra/k8s/data && sudo ./02-deploy.sh staging --skip-opensearch
```

Then prove the backups land, with a run by hand:

```sh
job="snap-$(date +%H%M%S)"
k -n $NS create job "$job" --from=cronjob/cassandra-snapshot
k -n $NS wait --for=condition=complete "job/$job" --timeout=15m || echo "not complete — read the log below"
k -n $NS logs "job/$job" | tail -5          # ends: cassandra-snapshot: done
for o in 0 1 2; do k -n $NS exec "cassandra-$o" -c cassandra -- nodetool listsnapshots | grep "jeiger-$(date -u +%Y%m%d)"; done
```

**Prod-data** is the same sequence with `NS=prod-data` and `./02-deploy.sh prod --skip-opensearch`.
Run it after staging is healthy. There TASK-108q changes only the selectors (PDB,
Services, the two CronJobs' lookups), the probes (TCP liveness, readiness every
30 s) and the two scripts, not resources, so the roll restarts each node once on
an unchanged footprint. On prod, `listsnapshots` may print `There are no
snapshots` while the keyspaces are empty; see Snapshots above.

`partition` is left at 0, which is the same as no partition. If a node does not
come back, stop there. The partition still protects the ordinals below it, and
`kubectl -n $NS describe pod cassandra-<n>` with the node's logs comes before
anything else.

### Adding a fourth node

Two things change. Raise `replicas` in the overlay, and give the nodes **real
rack labels**: today every node is `rack1`, which is right for three nodes and
RF=3 (every node holds a replica regardless) and wrong for four, where
`NetworkTopologyStrategy` would then have no way to avoid putting two replicas
in one failure domain. Run a repair afterwards, and `nodetool cleanup` on the
pre-existing nodes to drop the ranges they no longer own.

---

## Redis

### Who is the master?

```sh
kubectl -n $NS exec redis-0 -c sentinel -- redis-cli -p 26379 sentinel master jeiger
kubectl -n $NS exec redis-0 -c sentinel -- redis-cli -p 26379 sentinel get-master-addr-by-name jeiger
```

Applications never ask this. They connect to the `redis` Service, which is
HAProxy, which routes to whichever node answers `role:master`. A failover
needs no client change and no restart **only with both halves of TASK-108w in
place**: HAProxy's `on-marked-down shutdown-sessions` cuts the sessions still
open to the demoted node, and `apps/api` reconnects on `READONLY`. Without
them, staging rc.7 (2026-10-15) kept every long-lived connection on the
demoted node and logged READONLY until the pods were restarted.

### Forcing a failover

```sh
kubectl -n $NS exec redis-0 -c sentinel -- redis-cli -p 26379 sentinel failover jeiger
# ...then confirm the Service followed it:
PW=$(kubectl -n $NS get secret redis-credentials -o jsonpath='{.data.REDIS_PASSWORD}' | base64 -d)
kubectl -n $NS exec redis-0 -c redis -- env REDISCLI_AUTH="$PW" \
  redis-cli -h redis -p 6379 info replication | grep role
```

### Rolling a change through the nodes, one at a time (TASK-108r)

**Never during a Cassandra roll.** Roll one data store at a time, and start
Redis only once the Cassandra ring is confirmed whole and its restarts are flat.
Two stores restarting together turn one degraded dependency into two.

A change to the pod template, sentinel's limit for example, restarts **both**
containers of each pod, the data node included. The StatefulSet is `RollingUpdate`
with `OrderedReady`, so a plain apply would roll all three back to back, gated
only on Ready. Hold it with a `partition` as for Cassandra (above; the k3s proof
there applies unchanged), and release one ordinal at a time:

- **The master goes last, as a replica.** Before releasing the pod that is
  currently master, `sentinel failover jeiger` moves the role off it.
  HAProxy follows `role:master`, so clients don't notice.
- **Between pods, quorum is whole again and clients can still write.**
  `sentinel ckquorum jeiger` has to answer `OK 3 usable Sentinels`, and the
  `redis` Service (HAProxy) has to reach a node answering `role:master`, before
  the next ordinal is released.

```sh
k() { sudo k3s kubectl "$@"; }
NS=staging-data
# Files: the merge commit, exported as in § Cassandra "Rolling a change…" (SHA=…).
# First read what the apply will change (§ "Before any 02-deploy.sh") and STOP
# if anything outside Redis moved. Every 02-deploy.sh here carries
# --skip-opensearch: the OpenSearch upgrade runs before --no-wait returns.
sentinel() { k -n $NS exec "redis-$1" -c sentinel -- redis-cli -p 26379 "${@:2}"; }
master_pod() { sentinel 0 sentinel get-master-addr-by-name jeiger | head -1 | cut -d. -f1; }

sentinel 0 sentinel ckquorum jeiger           # expect: OK 3 usable Sentinels
k -n $NS patch sts redis --type merge -p '{"spec":{"updateStrategy":{"rollingUpdate":{"partition":3}}}}'
cd ~/jeiger-data/infra/k8s/data && sudo ./02-deploy.sh staging --no-wait --skip-opensearch

for o in 2 1 0; do
  if [ "$(master_pod)" = "redis-$o" ]; then
    sentinel "$o" sentinel failover jeiger
    until [ "$(master_pod)" != "redis-$o" ]; do sleep 5; done
    echo "master moved to $(master_pod)"
  fi
  k -n $NS patch sts redis --type merge -p "$(printf '{"spec":{"updateStrategy":{"rollingUpdate":{"partition":%d}}}}' "$o")"
  k -n $NS rollout status sts/redis --timeout=15m
  until sentinel "$o" sentinel ckquorum jeiger 2>/dev/null | grep -q '^OK 3 usable'; do sleep 10; done
  until k -n $NS exec "redis-$o" -c redis -- env REDISCLI_AUTH="$PW" redis-cli -h redis -p 6379 info replication 2>/dev/null | grep -q '^role:master'; do sleep 5; done
  echo "redis-$o rolled; quorum OK with 3 Sentinels; HAProxy reaches the master ($(master_pod))"
done
```

`PW` is the password from § Forcing a failover above
(`PW=$(k -n $NS get secret redis-credentials -o jsonpath='{.data.REDIS_PASSWORD}' | base64 -d)`);
set it before the loop.
When the loop is done, run `sudo ./02-deploy.sh staging --skip-opensearch` once
more, without `--no-wait`, so that it waits for every store.

**After the roll, prove the throttling is gone** (TASK-108r). For each sentinel,
it passes on all three of:

- **0 restarts** of the `sentinel` container;
- **0 `+tilt` events** in its log since the roll (the roll restarted every pod,
  so the current container's log is exactly that span);
- under 1% of CFS periods throttled **or** under 200 ms stalled
  (`throttled_usec`), over 60 s.

The percentage alone is not enough. A sentinel read minutes after its own
restart showed 1.2–3.2% of periods throttled (staging-data, 2026-10-15), while
what hurts Sentinel is the stall: a stall over 2 s is a TILT. Read it again an
hour later too.

```sh
for o in 0 1 2; do
  restarts=$(k -n $NS get pod "redis-$o" -o jsonpath='{.status.containerStatuses[?(@.name=="sentinel")].restartCount}')
  tilts=$(k -n $NS logs "redis-$o" -c sentinel | grep -c '+tilt' || true)
  a=$(k -n $NS exec "redis-$o" -c sentinel -- cat /sys/fs/cgroup/cpu.stat)
  sleep 60
  b=$(k -n $NS exec "redis-$o" -c sentinel -- cat /sys/fs/cgroup/cpu.stat)
  printf '%s\n%s\n' "$a" "$b" | awk -v pod="redis-$o" -v restarts="$restarts" -v tilts="$tilts" '
    $1=="nr_periods"     { p[++np]=$2 }
    $1=="nr_throttled"   { t[++nt]=$2 }
    $1=="throttled_usec" { u[++nu]=$2 }
    END { dp=p[2]-p[1]; dt=t[2]-t[1]; ms=(u[2]-u[1])/1000; pct=(dp ? 100*dt/dp : 0)
          ok=(restarts==0 && tilts==0 && (pct<1 || ms<200))
          printf "%s: restarts %d, +tilt %d, %d of %d periods throttled (%.2f%%), stalled %.0f ms in 60 s  %s\n", pod, restarts, tilts, dt, dp, pct, ms, (ok ? "OK" : "CHECK") }'
done
```

If the cluster has already run its Cassandra roll from the same commit, its
template is unchanged and the Cassandra partition step can be skipped. If not,
hold both before the one `02-deploy.sh`.

### The proxies' view

```sh
kubectl -n $NS port-forward deploy/redis-haproxy 8404:8404
# http://localhost:8404/stats — exactly one backend should be UP
```

An HAProxy with no backend UP means no node is answering `role:master`: either
Sentinel has not finished a failover, or the password the proxy renders its
health check with no longer matches. The second is what the
`jeiger.com/redis-credentials-version` annotation exists to prevent.

### Applying the proxies' session cut, then the failover drill (TASK-108w)

**What changed.** Each `server` line that `render-haproxy.sh` writes now carries
`on-marked-down shutdown-sessions`. When a node fails the `role:master` check,
HAProxy closes every session it holds to that node, and the client reconnects
to the new master. Measured against the pinned haproxy 3.4.4 and redis 8.10.1
images, the cut comes about 6 s after the failover. Each failing check waits out
`timeout check 2s` (`Layer7 timeout … expect string 'role:master'`), and
`fall 2` needs two of them. The cut session is logged with termination code
`DC`.

**This is a data-plane apply under TASK-108u's rules, in its own window.** Never
run it during a Cassandra, Redis or OpenSearch roll. `redis-haproxy` is a
Deployment (2 replicas, PDB `minAvailable: 1`), not a quorum store, so it needs
no `partition` hold. The guard in step 1b should print `pod template unchanged`
for both StatefulSets, because only the `redis-scripts` ConfigMap changes. That
ConfigMap is not hash-suffixed (`disableNameSuffixHash`), so **the apply does
not restart the proxies**: the explicit `rollout restart` below does. A proxy
restart closes the sessions on that proxy, and the clients reconnect through
the other one. That is safe on rc.7 too, because a socket that is _closed_ is
reconnected. Only a socket left open on a replica is stuck.

```sh
k() { sudo k3s kubectl "$@"; }
NS=staging-data
# Files: the merge commit, exported as in § Cassandra "Rolling a change…" (SHA=…).

# Before. All read-only.
#  - The stamp and the diff (§ "Before any 02-deploy.sh"): the only applied files
#    that may have moved are base/redis/render-haproxy.sh and
#    base/redis/haproxy.cfg.template (02-deploy.sh, docs/ and tests are not
#    applied). Anything else: STOP.
#  - The proxies, as they are now:
k -n $NS get deploy redis-haproxy                       # 2/2
k -n $NS exec deploy/redis-haproxy -c haproxy -- grep -c 'on-marked-down shutdown-sessions' /config/haproxy.cfg   # 0 before
k -n $NS exec deploy/redis-haproxy -c haproxy -- wget -qO- 'http://127.0.0.1:8404/stats;csv' | grep '^redis,redis-' | cut -d, -f2,18

# Apply. The overlay without OpenSearch, then the proxies one at a time.
cd ~/jeiger-data/infra/k8s/data && sudo ./02-deploy.sh staging --skip-opensearch
k -n $NS rollout restart deployment/redis-haproxy
k -n $NS rollout status deployment/redis-haproxy --timeout=300s

# After.
for p in $(k -n $NS get pods -l app.kubernetes.io/name=redis-haproxy -o name); do
  printf '%s: ' "$p"
  k -n $NS exec "$p" -c haproxy -- grep -c 'on-marked-down shutdown-sessions' /config/haproxy.cfg   # 3 on each
done
k -n $NS exec deploy/redis-haproxy -c haproxy -- wget -qO- 'http://127.0.0.1:8404/stats;csv' | grep '^redis,redis-' | cut -d, -f18 | grep -c '^UP'   # 1
```

**The failover drill (as brick on jeiger-1, read back by the prod operator;
staging-data, after the apply and once rc.8 is on staging).** It proves both halves together: the proxies cut the sessions, and
the applications reconnect by themselves. Run it in a quiet minute, and not in
the same window as any roll.

```sh
k() { sudo k3s kubectl "$@"; }
NS=staging-data
APP_NS=staging
sentinel() { k -n $NS exec "redis-$1" -c sentinel -- redis-cli -p 26379 "${@:2}"; }
master_pod() { sentinel 0 sentinel get-master-addr-by-name jeiger | head -1 | cut -d. -f1; }
readonly_lines() {   # READONLY lines per app deployable, every pod, over $1
  for d in api-core api-worker notification-worker indexer; do
    printf '%s %s ' "$d" "$1"
    k -n $APP_NS logs -l app.kubernetes.io/name=$d --all-containers --since="$1" --max-log-requests=10 | grep -c READONLY
  done
}

sentinel 0 sentinel ckquorum jeiger                      # OK 3 usable Sentinels
before=$(master_pod); echo "master: $before"
k -n $APP_NS get pods                                    # note the RESTARTS column
sentinel 0 sentinel failover jeiger
until [ "$(master_pod)" != "$before" ]; do sleep 2; done
echo "master moved: $before -> $(master_pod)"; date -u

sleep 120
readonly_lines 60s       # PASS: 0 for every deployable
readonly_lines 3m        # recorded: a handful in the first seconds is the window; thousands is rc.7
k -n $NS exec deploy/redis-haproxy -c haproxy -- wget -qO- 'http://127.0.0.1:8404/stats;csv' | grep '^redis,redis-' | cut -d, -f18 | grep -c '^UP'   # PASS: 1
k -n $NS logs -l app.kubernetes.io/name=redis-haproxy --since=5m | grep -E 'is DOWN|is UP| DC '   # the old master DOWN, sessions cut with DC
k -n $APP_NS get pods                                    # PASS: no RESTARTS added
```

Record the four `readonly_lines` results, the UP count, the haproxy lines and
the restart counts on TASK-108w. If READONLY is still climbing after two
minutes, restart the affected deployables (`k -n $APP_NS rollout restart
deploy/<name>`), which is what rc.7 needed, and record it as a failed drill.
Prod-data gets the same apply and drill in its own later window.

### Memory

`maxmemory-policy noeviction`, deliberately: these are sessions, OTP challenges
and rate-limit counters, and evicting one logs somebody out or lifts a security
control. A full Redis therefore **fails writes** rather than quietly discarding
data, which is loud and correct. P40's memory alert is what should reach an
operator first.

```sh
kubectl -n $NS exec redis-0 -c redis -- env REDISCLI_AUTH="$PW" redis-cli info memory | head -8
```

---

## OpenSearch

### Health

```sh
PW=$(kubectl -n $NS get secret opensearch-credentials -o jsonpath='{.data.ADMIN_PASSWORD}' | base64 -d)
printf 'user = "admin:%s"\n' "$PW" |
  kubectl -n $NS exec -i opensearch-cluster-master-0 -c opensearch -- curl -sS -K - \
  --cacert /usr/share/opensearch/config/certs/ca.crt \
  'https://localhost:9200/_cluster/health?pretty'
```

The password goes to `curl` as a config line on stdin (`-K -`), never as an
argument: `-u "admin:$PW"` would sit in the `exec` request and in the
container's process list. `printf` is a shell builtin, so it never appears as
a process of its own. The generated passwords are `[A-Za-z0-9]` plus `A1!`, so
nothing in them needs escaping inside the quoted `user` value.

`yellow` on a cluster with no indexes is correct — there is nothing to
replicate. `yellow` once the indexer has run means replica shards are
unassigned; `_cluster/allocation/explain` says why, and on this cluster the
answer is usually disk watermarks.

### Changing a user, a role or a password

**Editing the values file is not enough.** `allow_default_init_securityindex`
loads the security configuration into `.opendistro_security` once, on a fresh
cluster. After that it is a `securityadmin.sh` run with the admin certificate:

```sh
kubectl -n $NS exec -it opensearch-cluster-master-0 -c opensearch -- \
  /usr/share/opensearch/plugins/opensearch-security/tools/securityadmin.sh \
    -cd /usr/share/opensearch/config/opensearch-security \
    -icl -nhnv \
    -cacert /usr/share/opensearch/config/certs/ca.crt \
    -cert   /usr/share/opensearch/config/admin-certs/tls.crt \
    -key    /usr/share/opensearch/config/admin-certs/tls.key
```

`helm upgrade` first, so the mounted files are the new ones; the pods have to be
restarted for a changed Secret to reach `${envbc.*}` at all.

### Changing only a role's permissions

A role change needs no restart and no password: copy `roles.yml` out of the
values file into the pod and load **that one type**. `-t roles` replaces the
roles and nothing else — users, mappings and the plugin's built-in roles are
untouched (checked against a 3.8.0 node, TASK-108k). Run it once per data plane,
`NS=staging-data` and then `NS=prod-data`:

```sh
awk '/^      roles\.yml: \|$/{on=1; next} on && /^      [a-z_]+\.yml: \|$/{exit}
     on{sub(/^        /,""); print}' infra/k8s/data/values/opensearch.values.yaml \
  | kubectl -n $NS exec -i opensearch-cluster-master-0 -c opensearch -- sh -c 'cat > /tmp/roles.yml'

kubectl -n $NS exec opensearch-cluster-master-0 -c opensearch -- \
  /usr/share/opensearch/plugins/opensearch-security/tools/securityadmin.sh \
    -f /tmp/roles.yml -t roles \
    -icl -nhnv \
    -cacert /usr/share/opensearch/config/certs/ca.crt \
    -cert   /usr/share/opensearch/config/admin-certs/tls.crt \
    -key    /usr/share/opensearch/config/admin-certs/tls.key
```

It ends `Done with success`. Read the role back, as the cluster now holds it:

```sh
PW=$(kubectl -n $NS get secret opensearch-credentials -o jsonpath='{.data.ADMIN_PASSWORD}' | base64 -d)
printf 'user = "admin:%s"\n' "$PW" |
  kubectl -n $NS exec -i opensearch-cluster-master-0 -c opensearch -- curl -sS -K - \
  --cacert /usr/share/opensearch/config/certs/ca.crt \
  'https://localhost:9200/_plugins/_security/api/roles/jeiger_indexer?pretty'
```

Then `helm upgrade` the data plane (`02-deploy.sh`) when it next runs, so the
Secret matches what the cluster holds; a fresh cluster loads it from there.

**On `staging-data`, do not run `securityadmin.sh` inside the pod.** It starts a
second JVM in the OpenSearch container, and on staging's 1 GiB limit (512 MB heap)
the container is OOMKilled — exit 137, the pod restarts (TASK-108k, 2026-10-13;
`prod-data`'s 4 GiB ran it fine). For **one non-reserved role**, use the Security
REST API as `admin` (mapped to `all_access`, which
`plugins.security.restapi.roles_enabled` admits) — no JVM, no file. The body
**replaces the whole role**, so it carries every permission the values file gives
it:

```sh
PW=$(kubectl -n $NS get secret opensearch-credentials -o jsonpath='{.data.ADMIN_PASSWORD}' | base64 -d)
printf 'user = "admin:%s"\n' "$PW" |
  kubectl -n $NS exec -i opensearch-cluster-master-0 -c opensearch -- curl -sS -K - \
  --cacert /usr/share/opensearch/config/certs/ca.crt \
  -X PUT -H 'Content-Type: application/json' \
  'https://localhost:9200/_plugins/_security/api/roles/jeiger_indexer' \
  -d '{"cluster_permissions":["cluster_composite_ops","cluster:monitor/health"],"index_permissions":[{"index_patterns":["jeiger-*"],"allowed_actions":["read","write","create_index","indices:admin/delete","indices:admin/mapping/put","indices:admin/refresh*","indices:admin/aliases*"]}]}'
```

It answers `{"status":"OK","message":"'jeiger_indexer' updated."}`; read it back as
above. If `securityadmin.sh` must run on staging (several types at once), give
its JVM a small heap — the script passes `$JAVA_OPTS` to `java` (security
`3.8.0.0`, `tools/securityadmin.sh`): `kubectl exec … -- env JAVA_OPTS=-Xmx128m
…/securityadmin.sh …` — and check the pod's memory headroom first.

### Certificates

cert-manager renews the node and admin certificates every 90 days and
`certificates_hot_reload` picks them up without a restart.

```sh
kubectl -n $NS get certificate
kubectl -n $NS get certificate opensearch-node -o jsonpath='{.status.notAfter}{"\n"}'
```

A `Certificate` that is not `Ready` is the thing to fix before it expires, not
after: every node presents that certificate on the transport layer, so an
expired one takes the whole cluster apart at once.

### Applying an OpenSearch change in its own window (TASK-108v)

The OpenSearch release is a rolling restart of all three search nodes. It gets a
window of its own, never shared with a Cassandra or Redis roll, and it runs with
`--opensearch-only`. That skips the hold check, the provisioning Jobs, the
overlay and its stamp, then runs the Helm upgrade with a 30-minute wait and **no
automatic rollback**: a rollback of a degraded 3-node StatefulSet is a second
rolling restart (2026-10-15, Helm revision 3).

**What a values change does and doesn't do.** The `securityConfig` in the
values file is mounted into the pods and loaded into `.opendistro_security`
only on a fresh cluster (above). Rolling the release brings the **mounted**
files in line, which is what a fresh cluster or a later `securityadmin.sh` run
from the pod would load. It does **not** change a role that is already in the
security index. Read the live role before and after, so the window's effect is
known rather than assumed.

```sh
k() { sudo k3s kubectl "$@"; }
h() { sudo KUBECONFIG=/etc/rancher/k3s/k3s.yaml helm "$@"; }   # brick has no kubeconfig of its own
NS=staging-data
PW=$(k -n $NS get secret opensearch-credentials -o jsonpath='{.data.ADMIN_PASSWORD}' | base64 -d)
os() { printf 'user = "admin:%s"\n' "$PW" | k -n $NS exec -i opensearch-cluster-master-0 -c opensearch -- curl -sS -K - --cacert /usr/share/opensearch/config/certs/ca.crt "https://localhost:9200/$1"; }

# Before. All read-only.
#  - The stamp and the diff (§ "Before any 02-deploy.sh"): only values/opensearch*.yaml
#    (or OpenSearch's lines in versions.env) may have moved. Anything else: STOP.
#  - The cluster, the release and the live role:
os '_cluster/health?pretty'                            # green, or a known yellow
h -n $NS history opensearch                            # the revision you are leaving
os '_plugins/_security/api/roles/jeiger_indexer?pretty'

# Apply: the release alone.
cd ~/jeiger-data/infra/k8s/data && sudo ./02-deploy.sh staging --opensearch-only

# After.
k -n $NS get pods -l app.kubernetes.io/component=opensearch-cluster-master   # 3/3 Ready
os '_cluster/health?pretty'
h -n $NS history opensearch                            # a new revision, status deployed
k get ns $NS -o go-template='{{index .metadata.annotations "jeiger.com/opensearch-applied-sha"}}{{"\n"}}'
os '_plugins/_security/api/roles/jeiger_indexer?pretty'   # compare with Before

# If a node is not Ready, capture it BEFORE doing anything else. Revision 2
# stalled at 2/3 on 2026-10-15 and nobody yet knows why.
for p in $(k -n $NS get pods -l app.kubernetes.io/component=opensearch-cluster-master \
    -o jsonpath='{range .items[?(@.status.containerStatuses[0].ready==false)]}{.metadata.name}{"\n"}{end}'); do
  echo "===== $p"
  k -n $NS describe pod "$p" | tail -30
  k -n $NS logs "$p" -c opensearch --tail=80
done
os '_cat/recovery?active_only=true&v'                  # shard recoveries still running
```

**If the upgrade fails** (Helm exits non-zero after up to 30 minutes), nothing
rolls back by itself. Read the pods, `_cluster/health` and `helm history`
first. Then either fix forward, or roll back deliberately with
`h -n $NS rollback opensearch <revision>`, knowing that is another rolling
restart. Record what you saw on the task either way.

---

## MinIO

```sh
k() { sudo k3s kubectl "$@"; }       # brick on jeiger-1: k3s's own kubectl, no repo clone
RU=$(k -n $NS get secret minio-root -o jsonpath='{.data.MINIO_ROOT_USER}' | base64 -d)
RP=$(k -n $NS get secret minio-root -o jsonpath='{.data.MINIO_ROOT_PASSWORD}' | base64 -d)
mc() { k -n $NS exec -i minio-0 -- env MC_CONFIG_DIR=/tmp/mc MC_HOST_v="http://$RU:$RP@127.0.0.1:9000" mc "$@"; }

mc ls v                              # the three buckets
mc ls --recursive v/pg-backups | tail
mc ilm rule ls v/pg-backups          # the expiry policies
mc admin info v                      # disk usage — WATCH THIS
```

There is no browser console: `MINIO_BROWSER=off`, because nothing reaches this
Service from outside the cluster and an unauthenticated-by-default surface inside
it is not worth having. `mc` through `kubectl exec` is the operator path.

The owner runs these as `brick` on `jeiger-1`, which has no clone of this
repository and reaches the cluster as `sudo k3s kubectl`; that is all `k` is,
so on a machine with its own kubeconfig `k() { kubectl "$@"; }` works the same.

**A full `pg-backups` stops WAL archiving**, and then `pg_wal` on the primary
starts growing toward a database that will not accept writes. It is the single
disk-usage number most worth an alert.

`MC_CONFIG_DIR=/tmp/mc` because the container's root filesystem is read-only and
`mc` refuses to run without writing its config (`mkdir /home/nonroot/.mc:
read-only file system`, the pinned image, TASK-108m); `/tmp` is the pod's emptyDir.

### Applying the media account's bucket-metadata grant (PRD §12 q1217) — owner

TASK-108m gave the `jeiger-media` policy a third statement:
`s3:GetBucketPolicy` and `s3:GetBucketPolicyStatus` on `media-private` and
`media-public`. It reads bucket metadata only; it adds no object access. It is
what lets every storage pod's boot check prove `media-private` private: MinIO
has no ACLs, so "the bucket has no policy" is exact. Until the grant is applied,
the boot line honestly reads `Could not confirm bucket "media-private" is
private (… Anonymous read: anonymous listing refused; object reads unproven …)`.

It is a data-plane write, so **the owner applies it**, once on `staging-data`
and once on `prod-data`. Either:

**(a) Re-run provisioning**, from a checkout carrying it: `./02-deploy.sh
staging` (then `prod`). It deletes and recreates the `minio-provision` Job with
the new script, which recreates the policy (`policy create` replaces it in
place).

**(b) Only the policy**, with the helpers above (`k`, `mc`), on `jeiger-1` and
with no checkout. The document is the one `provision.sh` writes, and
`data-runbook.test.ts` fails CI if the two ever differ:

```sh
k -n $NS exec -i minio-0 -- sh -c 'cat > /tmp/policy-media.json' <<'JSON'
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["s3:ListBucket", "s3:GetBucketLocation"],
      "Resource": ["arn:aws:s3:::media-private", "arn:aws:s3:::media-public"]
    },
    {
      "Effect": "Allow",
      "Action": ["s3:GetObject", "s3:PutObject", "s3:DeleteObject", "s3:AbortMultipartUpload", "s3:ListMultipartUploadParts"],
      "Resource": ["arn:aws:s3:::media-private/*", "arn:aws:s3:::media-public/*"]
    },
    {
      "Effect": "Allow",
      "Action": ["s3:GetBucketPolicy", "s3:GetBucketPolicyStatus"],
      "Resource": ["arn:aws:s3:::media-private", "arn:aws:s3:::media-public"]
    }
  ]
}
JSON
mc admin policy create v jeiger-media /tmp/policy-media.json
k -n $NS exec minio-0 -- rm -f /tmp/policy-media.json
```

Read it back either way:

```sh
mc admin policy info v jeiger-media
```

Three statements, the last
`{"Effect":"Allow","Action":["s3:GetBucketPolicy","s3:GetBucketPolicyStatus"],"Resource":["arn:aws:s3:::media-private","arn:aws:s3:::media-public"]}`
(MinIO may print the actions and resources in another order). Path (b) was
pre-run against the pinned image with a read-only root (TASK-108m), with the
document piped from `provision.sh` by `awk`; the heredoc above sends the same
bytes into the same `sh -c 'cat > …'`. The owner applied path (b) on both data
planes on 2026-10-14 (staging-data 18:12:43Z, prod-data 18:15:51Z) and the prod
operator read back the three statements. The grant takes effect at once. Pods read it at their next boot (a restart or the next
release), and the prod operator then reads `Bucket "media-private" is private
(The bucket has no policy)` on the boot line.

---

## Re-running the whole thing

Every script in this directory is idempotent:

```sh
./01-install-operators.sh        # operators, StorageClass, sysctl assertion
./02-deploy.sh staging           # the stores
./03-verify.sh staging           # the acceptance checks, with a backup and a restore
./03-verify.sh staging --quick   # ...without them
```

### Before any `02-deploy.sh`: what will it change? (TASK-108t)

`02-deploy.sh` applies **everything** under `infra/k8s/data`: base, overlays,
`values/` (the OpenSearch release) and `versions.env`. Reviewing a PR's own
files is not enough. On 2026-10-14 a Cassandra-only apply also rolled
OpenSearch, because `values/opensearch.values.yaml` had changed since the last
apply and nobody had diffed `values/`. So before any run:

As `brick` on jeiger-1, `k` and `h` below are k3s's own kubectl and a `helm`
that can reach the cluster (brick has no kubeconfig of its own):

```sh
k() { sudo k3s kubectl "$@"; }
h() { sudo KUBECONFIG=/etc/rancher/k3s/k3s.yaml helm "$@"; }
```

1. **What was applied last.** `02-deploy.sh` stamps the data namespace on every
   successful run: `jeiger.com/data-applied-sha` once the overlay is applied,
   and `jeiger.com/opensearch-applied-sha` once the OpenSearch release is.
   Each has an `…-applied-at` beside it.

   ```sh
   k get ns staging-data -o go-template='{{range $k, $v := .metadata.annotations}}{{$k}}={{$v}}{{"\n"}}{{end}}' | grep applied
   ```

   No stamp means the namespace predates TASK-108t. Write the first stamps once,
   by hand, from what is known to have been applied there:

   - **staging-data** (prod operator, 2026-10-15). The overlay was applied at
     `4b34c9b1` (around 02:45 UTC). OpenSearch is at `e9807a2b`, because Helm
     revision 3 is a rollback to revision 1, and its values did not change
     until `cd5ca66d`.

     ```sh
     k annotate ns staging-data --overwrite jeiger.com/data-applied-sha=4b34c9b156b08f2d77d6d8f95b715f4aaf4a60a2 jeiger.com/opensearch-applied-sha=e9807a2bc156b160a0ea681118b1a02479dfd67b
     ```

   - **prod-data: unknown. Read it before stamping.**
     `h -n prod-data history opensearch` gives the OpenSearch revision and
     when it was applied. The overlay's commit has to come from whoever ran the
     last `02-deploy.sh prod`; start with the 2026-10-12 evidence file,
     `deploy-prod.txt`. Don't guess: a wrong stamp makes the next diff lie.

2. **Everything that differs**, in the prod operator's clone:

   ```sh
   sudo -u claude-ops git -C /home/claude-ops/jeiger diff --stat <last-applied> <sha> -- infra/k8s/data
   ```

   `02-deploy.sh` prints the same list itself when it runs from a clone, and the
   command to run when it runs from an export. **Stop if anything outside the
   store you are changing moved.** That includes another store's manifests,
   `values/` and `versions.env`. Apply it separately, reviewed for what it rolls.

3. **Leave OpenSearch alone when the change is not about it:**
   `./02-deploy.sh staging --skip-opensearch` applies the overlay and skips the
   Helm release entirely (no certificate wait, no upgrade, no stamp).

4. **A quorum store rolls only under a hold.** Before it changes anything,
   `02-deploy.sh` refuses when the apply would change the pod template of the
   Cassandra or Redis StatefulSet while that StatefulSet is not held
   (`partition` below its replica count). It prints the exact `kubectl patch`
   to hold it. It compares a server-side dry-run of the same apply with the
   live template, so an unchanged store is never stopped. `--allow-unheld-roll`
   is the deliberate way past it. On 2026-10-15 the hold step was missed and
   Cassandra rolled unheld (TASK-108q).

An export made with `git archive <sha>` knows its own commit: `SOURCE_COMMIT`
is filled in by `export-subst` (`.gitattributes`), so the stamp names the commit
you exported. From a clone with local edits, the stamp carries `+dirty`.

**OpenSearch's Helm upgrade does not roll back by itself any more.** It waits up
to 30 minutes, and on failure it stops with the cluster as the roll left it,
because an automatic rollback of a 3-node StatefulSet is a second rolling
restart of an already-degraded cluster. Read the state first
(`k -n $NS get pods -l app.kubernetes.io/component=opensearch-cluster-master`,
`h -n $NS history opensearch`), then choose `h -n $NS rollback opensearch <rev>`
or a fix forward.

`02-deploy.sh` deletes and recreates the two provisioning Jobs on every run —
that is what makes a changed grant, bucket policy or rotated credential actually
converge, since a Job's pod template is immutable and an apply over an unchanged
one does nothing.
