# Point-in-time recovery

How to put the JEIGER database back to a moment before something went wrong.

The nightly `backup-verify` CronJob already proves the archive _restores_; this
document is about restoring it **to a chosen instant**, which is the case that
matters when the damage was done by a query rather than by hardware.

---

## What makes this possible

Two things, and both have to be working:

|                 | What it is                                  | Where it comes from                                  |
| --------------- | ------------------------------------------- | ---------------------------------------------------- |
| **Base backup** | a physical copy of the whole data directory | `ScheduledBackup pg-jeiger-nightly`, 02:00 UTC       |
| **WAL archive** | every transaction since, 16 MB at a time    | `archive_command`, continuous, `isWALArchiver: true` |

A recovery replays the WAL on top of the most recent base backup that precedes
the target time. So the _oldest_ moment you can reach is the first base backup
inside the `retentionPolicy: 30d` window, and the _newest_ is the last archived
segment — usually seconds ago, occasionally a few minutes if the archiver is
behind.

**WAL archiving alone restores nothing.** A base backup alone restores one
moment. `03-verify.sh` asserts both, and `pg_stat_archiver.failed_count` is the
number to watch:

```sh
kubectl -n staging-data exec pg-jeiger-1 -c postgres -- \
  psql -c 'SELECT * FROM pg_stat_archiver;'
```

---

## The rule: recover into a NEW cluster, never over the old one

A PITR creates a second `Cluster` alongside the damaged one. That is not
caution for its own sake — it is what lets you look at the recovered data,
decide it is the right moment, and only then move traffic. Recovering in place
destroys the evidence of what went wrong and gives you nothing to compare
against if you guessed the timestamp wrong.

---

## 1. Find the moment

Before anything else, write down the timestamp you are aiming at **in UTC**, and
where it came from. `targetTime` accepts a timestamp with a time zone; be
explicit rather than relying on the cluster's idea of local time.

```sh
# What is actually in the archive, and how far back it goes
kubectl -n staging-data exec minio-0 -- env \
  MC_HOST_v="http://$(kubectl -n staging-data get secret minio-root -o jsonpath='{.data.MINIO_ROOT_USER}' | base64 -d):$(kubectl -n staging-data get secret minio-root -o jsonpath='{.data.MINIO_ROOT_PASSWORD}' | base64 -d)@127.0.0.1:9000" \
  mc ls --recursive v/pg-backups/pg-jeiger/base/

# The Backup objects the operator knows about
kubectl -n staging-data get backups \
  -o custom-columns='NAME:.metadata.name,PHASE:.status.phase,STARTED:.status.startedAt,STOPPED:.status.stoppedAt'
```

Pick a target that is **before** the damage and **after** a completed base
backup. If in doubt aim earlier: a recovery that lands too early can be repeated
with a later target; one that lands too late has to be thrown away and repeated
anyway.

---

## 2. Recover into a new cluster

Applied into the **restore** namespace, which already has the object-store
credentials and the NetworkPolicy to reach MinIO. Substitute the namespace, the
target time, and the storage size (at least the source cluster's).

```yaml
apiVersion: barmancloud.cnpg.io/v1
kind: ObjectStore
metadata:
  name: pitr-source
  namespace: staging-restore
spec:
  configuration:
    destinationPath: s3://pg-backups/
    endpointURL: http://minio.staging-data.svc.cluster.local:9000
    s3Credentials:
      accessKeyId:
        name: object-store-credentials
        key: ACCESS_KEY_ID
      secretAccessKey:
        name: object-store-credentials
        key: ACCESS_SECRET_KEY
---
apiVersion: postgresql.cnpg.io/v1
kind: Cluster
metadata:
  name: pg-pitr
  namespace: staging-restore
spec:
  instances: 1
  imageName: jeiger/postgis:16.15-postgis-3.6
  imagePullPolicy: IfNotPresent
  enableSuperuserAccess: false
  storage:
    storageClass: jeiger-data
    size: 20Gi
  resources:
    requests: { cpu: 250m, memory: 1Gi }
    limits: { cpu: '2', memory: 1Gi }

  # NO `plugins` STANZA. With one, this cluster would archive ITS OWN WAL into
  # the production archive under the same server name and corrupt the timeline
  # history of the thing you are recovering from. Recovery reads through
  # `externalClusters`, which is the read-only direction.
  bootstrap:
    recovery:
      source: archive
      recoveryTarget:
        # The instant to stop at. `targetTime` is the usual one; the plugin also
        # supports targetXID, targetName (a pg_create_restore_point label) and
        # targetLSN.
        targetTime: '2026-09-12 14:35:00.000000+00'
        # `promote` leaves the cluster writable at that instant. The alternative,
        # `pause`, stops recovery and waits — useful if you want to inspect and
        # then continue to a later target, and a trap if you forget, because the
        # database stays read-only and looks broken.
        targetAction: promote

  externalClusters:
    - name: archive
      plugin:
        name: barman-cloud.cloudnative-pg.io
        parameters:
          barmanObjectName: pitr-source
          # The SOURCE cluster's name inside the bucket, not this one's. Wrong
          # here and the restore reports "no backup found" against a bucket that
          # is full of backups.
          serverName: pg-jeiger
```

```sh
kubectl apply -f pitr.yaml
kubectl -n staging-restore get cluster pg-pitr -w
```

Watch the instance's log if it stalls — the interesting lines are `restored log
file`, `consistent recovery state reached`, and `recovery stopping before commit
of transaction`:

```sh
kubectl -n staging-restore logs -l cnpg.io/cluster=pg-pitr -c postgres -f
```

---

## 3. Check you landed where you meant to

```sh
PRIMARY=$(kubectl -n staging-restore get pods \
  -l cnpg.io/cluster=pg-pitr,cnpg.io/instanceRole=primary \
  -o jsonpath='{.items[0].metadata.name}')

# Is it writable? (targetAction: promote)
kubectl -n staging-restore exec "$PRIMARY" -c postgres -- \
  psql -d jeiger -c 'SELECT pg_is_in_recovery();'

# The data you came for.
kubectl -n staging-restore exec -it "$PRIMARY" -c postgres -- psql -d jeiger
```

If the moment is wrong, delete the cluster **and its PVC** and repeat with a
different `targetTime`. CloudNativePG deliberately leaves the volume behind:

```sh
kubectl -n staging-restore delete cluster pg-pitr
kubectl -n staging-restore delete pvc -l cnpg.io/cluster=pg-pitr
```

---

## 4. Getting the data back into production

There is no single right answer and the choice is a judgement call, so it is
**not** automated here. The two shapes:

**Copy the rows back.** Right when the damage is bounded — one table, one
tenant, one delete. `pg_dump --table` from the recovered cluster, restore into
the live one, with the application quiet. Nothing else is lost.

**Promote the recovery to be the new production.** Right when the damage is
wide. It means accepting the loss of everything committed after `targetTime`, so
it needs a decision from someone who can weigh that — and P38's charts have to
be repointed, which is a deploy, not a `kubectl` command.

Either way, **take a fresh base backup immediately afterwards**
(`./04-backup-now.sh staging`): the archive's timeline has changed and the next
recovery should not have to reason about a branch.

---

## Rehearsing it

The nightly `backup-verify` CronJob is a rehearsal of the _mechanism_ — it
restores the latest backup and counts rows. It does not rehearse a **target
time**, because there is no obviously right one to choose automatically.

Rehearse this document by hand after any change to the archive configuration,
and record the result. The failure it is looking for is not "the restore broke"
— that the CronJob catches nightly — but "the timestamp we asked for is not the
one we got", which only a human comparing data can see.
