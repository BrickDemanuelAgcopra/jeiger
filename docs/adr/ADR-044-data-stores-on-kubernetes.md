# ADR-044 — Data stores on Kubernetes: an operator for PostgreSQL, StatefulSets for the rest

- **Status:** Accepted
- **Date:** 2026-09-12
- **Task:** P37 · TASK-037
- **Refs:** PDD §16 (StatefulSets, Backups) · PDD §20 (Cassandra ops risk) · PDD §5.1 ·
  CLAUDE.md (Data, Security & infrastructure) · ADR-043 (the cluster these run in) ·
  `infra/k8s/data/`

> **Not ADR-010.** The P37 prompt says "choose CloudNativePG vs Bitnami; justify in
> ADR-010", but ADR-010 was taken by P04 for OpenTelemetry tracing — the implementation
> plan's number is stale, and an ADR that overwrote an accepted decision would be worse
> than a renumbering. The decision the prompt asks for is §1 below.

## Context

P36 left a cluster with namespaces, Pod Security Standards, quotas, default-deny
NetworkPolicies, ingress, TLS and Sealed Secrets — and `prod-data` / `staging-data`
empty. Every module built in P05–P35 talks to four stores (`DATABASE_URL`,
`CASSANDRA_CONTACT_POINTS`, `REDIS_URL`, `OPENSEARCH_URL`, plus `S3_*`) and none of them
existed anywhere but `infra/local/docker-compose.yml`. P38's charts cannot deploy against
nothing, and P41's staging release cannot happen until a backup has actually been
restored.

PDD §16 says what to build: "StatefulSets for PostgreSQL (primary + replica), Cassandra
(3 nodes), Redis (sentinel), OpenSearch (3 nodes)", with "nightly Postgres base backup +
WAL; Cassandra snapshots; object-store versioning".

---

## 1. PostgreSQL: CloudNativePG, not Bitnami — on evidence rather than taste

**Decision.** The CloudNativePG operator (chart `cloudnative-pg` 0.29.0, operator 1.30.0)
with a two-instance `Cluster`.

The prompt frames this as a preference. It is not one any more.

`bitnami/postgresql` on Docker Hub now publishes exactly **two** non-digest tags —
`latest` and `latest-metadata` — verified across three pages of the registry API.
Versioned images moved behind the Bitnami Secure Images subscription in August 2025, and
the free mirror `bitnamilegacy/postgresql` is frozen: its newest tag is
`17.6.0-debian-12-r4`, pushed 2025-08-28, and it receives no security updates.

CLAUDE.md requires pinning exact versions and forbids unresolved high/critical
advisories. A repository with one rolling tag and a frozen mirror satisfies neither, on
the container that holds every row of transactional truth.

CloudNativePG is also simply the better fit, and would have been chosen anyway:
automatic failover elected on the Kubernetes API rather than on a Postgres vote, TLS
certificates it mints and rotates itself, `managed.roles` so a password rotation is a
Secret change, continuous WAL archiving, and the `cnpg_pg_replication_lag` metric this
task's acceptance criterion names — none of which a hand-written StatefulSet gets for
free.

**Consequence.** One more operator to keep patched, and a CRD surface P38 and P40 have to
know about. `enablePodMonitor` stays **false** until P40 installs the Prometheus Operator
CRDs; the metrics are served regardless, and `03-verify.sh` scrapes them through the API
server's pod proxy.

---

## 2. Backups: the CNPG-I Barman Cloud plugin, not the in-core stanza

**Decision.** `barmancloud.cnpg.io/v1 ObjectStore` + `.spec.plugins`, plugin v0.8.0.

CloudNativePG deprecated in-core `.spec.backup.barmanObjectStore` in 1.26 and is
progressively removing it in favour of CNPG-I plugins. Writing the in-core form today
would be writing a migration for somebody else.

Two things about it are easy to get wrong and are therefore written next to the
manifests: `isWALArchiver: true` is what sets `archive_command` (a cluster with the
plugin listed and the flag missing serves traffic happily and archives nothing), and
`method: plugin` is **not** the default on a `Backup` or `ScheduledBackup` — the default
is still `barmanObjectStore`, so omitting it produces a backup that fails against a
cluster configured this way.

**Consequence.** cert-manager becomes a hard dependency of the data layer, because the
plugin and the operator authenticate to each other with mTLS.

---

## 3. JEIGER maintains its own PostGIS operand image

**Decision.** `infra/k8s/data/images/postgis.Dockerfile` builds
`jeiger/postgis:16.15-postgis-3.6` from `ghcr.io/cloudnative-pg/postgresql:16.15-standard-trixie`
plus the PGDG PostGIS package.

There is no current PostGIS operand image to use instead. `ghcr.io/cloudnative-pg/postgis:17-3.5`
was built **2025-08-14**, carries PostgreSQL **17.5**, and is Debian **bullseye**
(`pgdg110`) — the distribution CloudNativePG's own container project announced it had
discontinued in August 2025. JEIGER's schema needs `postgis`, `pgcrypto`, `citext` and
`pg_trgm`; the last three ship with the server and PostGIS does not.

**PostgreSQL 16**, matching `infra/local/docker-compose.yml`. Every migration and every
Testcontainers run in this repository has executed against a 16, and staging on a
different major is a production-only bug waiting for traffic. A major bump is its own
task, touching both.

The Dockerfile asserts the four extension control files exist and fails the build if one
is missing — a build that installed the wrong package otherwise succeeds and fails at
bootstrap, by which time the cluster has already taken its PVC.

**Consequence.** One more image JEIGER is responsible for rebuilding when its base is
rebuilt (weekly, upstream). It is deliberately **not** in `infra/docker/`: that directory
is the eight PDD §16 deployables, and `dockerfiles.test.ts` asserts exactly that list and
that every Dockerfile there ends `USER node`. This is a database operand running as
uid 26, and weakening a correct test to accommodate it would be the wrong trade.

---

## 4. Object storage in-cluster, with the off-site copy named and unconfigured

**Decision.** MinIO as a single-replica StatefulSet in each data namespace, holding
`pg-backups`, `media-private` and `media-public`; versioning on all three; lifecycle
rules bounding what versioning would otherwise accumulate.

The alternative — pointing the `ObjectStore` straight at Contabo Object Storage — was
rejected for a specific reason: **the WAL archive runs in a sidecar inside every
PostgreSQL pod**, so an external endpoint means every database pod needs internet egress.
With MinIO in-cluster, exactly one pod carries `jeiger.app/egress-internet: "true"` and
the databases keep no route off the cluster at all.

**This is not yet a disaster-recovery plan and the runbook says so in those words.** What
closes the gap is MinIO replicating `pg-backups` to Contabo, which needs credentials this
repository does not have. `docs/RUNBOOK.md` § "What this backup is not" carries the
commands and the honest sentence: a nightly restore that passes for a year says nothing
about the day the cluster is gone.

**Two findings worth recording.** `minio/minio` **no longer exists on Docker Hub** — 404
from the Hub API, `insufficient_scope` from the registry — so `infra/local/docker-compose.yml`
and `apps/api/test/setup/containers.ts` were both pinned at an image that could not be
pulled on a clean machine; P37 repointed them to `quay.io` at the same digests. And
`mc ilm rule import` rejects valid S3 lifecycle JSON ("The XML you provided was not
well-formed"), so the rules are set with `mc ilm rule add` flags instead.

---

## 5. Cassandra, Redis and OpenSearch: no operator, except where the bootstrap earns one

**Decision.** Hand-written StatefulSets for Cassandra and Redis; the official chart for
OpenSearch.

k8ssandra would bring a second operator, its own CRDs and a management-API sidecar into a
namespace meant to hold databases, to manage three nodes whose topology never changes. A
StatefulSet plus two CronJobs is less to understand and less to keep patched.

OpenSearch is the exception because of one thing: getting the security configuration into
`.opendistro_security` on a fresh cluster, and **only** on a fresh cluster, is fiddly and
the chart already does it. Everything in `values/opensearch.values.yaml` beyond that is a
correction to a chart default — `enableInitChown: false` (its `busybox` chown container
is root and unpinned, which `restricted` rejects), `podManagementPolicy: OrderedReady`,
and `sysctl`/`sysctlInit` both off because `vm.max_map_count` is a node setting a pod
under `restricted` may not make.

**No demo certificates.** The OpenSearch image installs a well-known key pair whose
private keys are in the project's own source repository; `infra/local` runs them on
purpose and staging must not. cert-manager issues a CA, a node certificate and a
separate admin certificate. `DISABLE_INSTALL_DEMO_CONFIG` stops the image writing over
them, and the acceptance run asserts `esnode.pem` and `kirk.pem` are not merely unused but
absent.

**No password hashes in this repository.** `internal_users.yml` uses
`hash: "${envbc.OPENSEARCH_ADMIN_PASSWORD}"`; the security plugin bcrypts the environment
variable's value at load time, so rotating a password is a Secret change rather than a
`hash.sh` run.

---

## 6. Redis: Sentinel decides, HAProxy routes

**Decision.** Three Redis nodes each with a Sentinel, plus a two-replica HAProxy
Deployment that owns the `redis` Service.

PDD §16 says "Redis (sentinel)", and Sentinel is what performs the failover. But a client
has to be _told_ about it, and `apps/api` is not built to listen: `RedisRegistry`
constructs `new Redis(REDIS_URL)` from one URL, and ioredis's Sentinel support is a
different constructor shape (`{sentinels, name}`) with no URL form.

So either the application learns about Sentinel — an `apps/api` change, which is not an
infrastructure prompt's to make — or something presents the current master at a fixed
address. HAProxy's `tcp-check` sequence (`AUTH`, `PING`, `INFO replication`, expect
`role:master`) is that, and it needs no application change. Three Sentinels, not two:
a two-node set can never reach a majority and therefore has no failover at all.

**Consequence.** One more component on the path to every session read. The alternative is
recorded in PRD §12; whoever takes it deletes `base/redis/haproxy.yaml` and adds a
connection shape to test.

**Two things the implementation depends on.** HAProxy's resolver does **not** apply
`resolv.conf` search domains, so every server line must be fully qualified — which is why
the config is rendered at startup rather than mounted. And `init-addr last,libc,none` is
required: without it HAProxy refuses to start when one backend name does not resolve, so
a namespace where Redis is still pulling its image produces a proxy in CrashLoopBackOff
and a symptom that reads "Redis is down".

---

## 7. Cassandra's log tables keep no TTL, and P37 does not get to change that

PDD §20 mitigates "Cassandra operational load on a VPS cluster" with "3 nodes, strict
TTLs on logs, roll older analytics into Postgres aggregates". P37 delivers the first and
the operational apparatus around it — a weekly `nodetool repair -pr -full`, nightly
snapshots with rotation, RF=3 across three nodes — and deliberately **not** the TTLs.

`notification_log`, `product_action_log`, `user_audit_trail`, `analytics_events` and the
two message tables each carry `default_time_to_live = 0` **with a written reason**: PRD
§12 questions 16, 61, 68 and 85, each recording that no design document states a
retention period and that **P89 owns retention**. The one TTL in the schema is 24 hours on
`message_client_tokens`, because a dedupe window is a window.

A number invented in an infrastructure prompt would silently expire evidence of what the
platform sent and what an administrator did. The tension between PDD §20 and those four
answers is recorded as a new open question rather than resolved here.

**The repair is the part that is not optional.** `gc_grace_seconds` is 10 days; a replica
that misses a delete and is not repaired inside that window _resurrects the deleted row_
once the tombstone has been compacted away. On `user_audit_trail` or a block record that
is a correctness bug that looks like a ghost.

---

## 8. Five defects the acceptance run found, which is the argument for having one

None of these was visible from the manifests, and every one of them produces a cluster
that looks healthy.

1. **The least-privilege lockdown broke the operator's own observability.**
   `REVOKE ALL ON DATABASE jeiger FROM PUBLIC` also revoked CONNECT from
   `cnpg_metrics_exporter`, so every replication metric stopped collecting and `/metrics`
   published `cnpg_errors_total` instead of a lag. The cluster stayed healthy; the only
   symptom was a dashboard that was **empty rather than wrong**. Fixed by granting CONNECT
   to `pg_monitor` — a built-in group the exporter is a member of, which exists at initdb
   time whereas the exporter role does not (CloudNativePG creates it _after_
   `postInitApplicationSQL`). `03-verify.sh` now asserts `cnpg_errors_total` is absent.

2. **WAL archiving working while base backups OOM-killed.** The barman sidecar at a
   128 Mi limit handled a 16 MB segment and died on a whole data directory —
   `lastReason=OOMKilled exit=137`, `Backup ... failed: rpc error ... EOF` — while
   `pg_stat_archiver` cheerfully reported `archived_count=9`. This is the worst shape the
   data layer can have: a cluster that looks backed up and restores nothing. 512 Mi, with
   requests equal to limits so the PostgreSQL pod keeps `Guaranteed` QoS.

3. **A completed backup is not yet a restorable one.** Recovery needs the WAL segment
   containing the backup's start position, and a segment is archived only when it fills.
   Restoring a backup taken seconds earlier against an idle cluster fails with "first
   needed WAL in the archive ... not found" against a bucket that visibly holds the
   backup. Fixed twice over: `archive_timeout: 300` bounds it to five minutes in general
   (and is the RPO), and `04-backup-now.sh` now forces a WAL switch and waits for the
   segment to land, so a backup it took is restorable when it returns.

4. **The API-server NetworkPolicy named the wrong private range.** The rule matches the
   destination the CNI sees — the node's address _after_ DNAT — and a node's address is
   whatever its host network gives it. A rule naming only `10.0.0.0/8` produced
   `dial tcp 10.43.0.1:443: connect: connection refused` in CloudNativePG's initdb job on
   a cluster whose node was `172.17.0.2`. All three private ranges, two ports.

5. **`registry.k8s.io/kubectl` is distroless.** Every CronJob here wraps kubectl in a
   shell loop, so all three would have failed at
   `exec: "sh": executable file not found in $PATH` — at 03:00 on a Sunday. `alpine/k8s`
   instead, which brought its own consequence: busybox `date` rejects
   `date -d "-7 days"`, so the snapshot rotation does its arithmetic in seconds since the
   epoch.

Three smaller ones in the same vein: `cp -a` cannot preserve timestamps onto an
emptyDir's root (`Operation not permitted`, an initContainer that fails talking about
times); a Secret volume mounted `0400` is unreadable without an `fsGroup`, because the
group read bit is what the kubelet adds; and a container requesting less memory than the
namespace's `LimitRange` floor produces a Deployment with `ReplicaFailure: FailedCreate`
and **no pod at all** to look at.

---

## 9. P36's quotas were sized before the stores existed, and did not fit them

`staging-data` and `prod-data` would both have rejected the workloads PDD §16 names. The
`limits.cpu` ceilings were the worst of it: a database is given a generous CPU limit and a
modest request, so the _sum of limits_ in a namespace full of databases is several times
the hardware — which is fine, because limits are not reservations, and is exactly what a
`limits.cpu` quota counts.

Amended, with the arithmetic written into `10-quotas.yaml` beside each number so the next
person to add a store can redo it rather than guess. This is the amendment PRD §12
question 188 anticipated.

Related: memory requests equal memory limits on every store. A database whose request is
below its limit is `Burstable`, and the page cache its performance rests on is exactly the
memory the kubelet treats as reclaimable. CPU is left burstable because it is
compressible — a throttled query is slow, an evicted database is an outage.

---

## Consequences

- P38's charts must set `jeiger.app/data-client: "true"` on api/worker/game pods, mount
  the PostgreSQL CA at `DATABASE_SSL_CA_PATH` and the OpenSearch CA at
  `NODE_EXTRA_CA_CERTS`, and read the same Secrets `docs/SECRETS.md` lists.
- P40 flips `monitoring.enablePodMonitor` to `true` once the Prometheus Operator CRDs
  exist, and owns the alerts the runbook keeps pointing at: replication lag, MinIO disk,
  Redis memory, `pg_stat_archiver.failed_count`, and the backup-verify job's exit status.
- P41 cannot call staging done until the Contabo Object Storage replication exists. Until
  then the backups are on the cluster they back up.
- `restricted` survived, which answers ADR-043's open question 187. All five workloads run
  non-root with every capability dropped; three also run with a read-only root filesystem,
  and the two that do not (Cassandra rewrites its own config, OpenSearch its keystore) say
  so where it is set. The one thing that had to move to the host is `vm.max_map_count`.

## References

- `infra/k8s/data/` — README, `versions.env`, `docs/{SECRETS,RUNBOOK,PITR}.md`,
  `evidence/acceptance.txt`
- ADR-043 — the cluster, its namespaces, its network model and its ingress
- PRD §12 questions 189–195 — the decisions this task recorded rather than resolved
