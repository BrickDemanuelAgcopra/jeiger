# `infra/k8s/data` — the data stores

PDD §5.1's four stores and the object storage they need, as they run in the
cluster `infra/k8s/bootstrap` builds. P37 · TASK-037.

```
PostgreSQL + PostGIS   CloudNativePG Cluster, primary + streaming replica
Cassandra              3-node StatefulSet, PasswordAuthenticator, RF=3
Redis                  3 nodes + Sentinel, behind an HAProxy that is the master
OpenSearch             3 nodes, security plugin, cert-manager certificates
MinIO                  the S3 buckets: pg-backups, media-private, media-public
```

Everything lives in `<env>-data` (`staging-data`, `prod-data`). Nothing in
either namespace is reachable from outside the cluster: default-deny in both
directions, `services.loadbalancers: "0"`, `services.nodeports: "0"`, and the
only way in is a pod labelled `jeiger.com/data-client: "true"` in the app
namespace carrying the same `jeiger.com/env`.

The nightly restore-verify runs in `<env>-restore`, which holds nothing else.

---

## Prerequisites

`infra/k8s/bootstrap` must have run: the namespaces, the quotas, the
NetworkPolicies, and **cert-manager**, which both the Barman Cloud plugin and
the OpenSearch certificates depend on.

`vm.max_map_count >= 262144` on every node — `01-harden-vps.sh` sets it, and
`01-install-operators.sh` refuses to continue without it, because OpenSearch
cannot raise it from inside a pod under the `restricted` Pod Security Standard.

`kubectl`, `helm` and `openssl` on the machine running these scripts.

---

## Deploying

```sh
export KUBECONFIG=...                     # check `kubectl config current-context`

./01-install-operators.sh                 # once per cluster
./images/build-postgis.sh --load-local    # local; a real cluster pulls what
                                          # .github/workflows/operand-images.yml publishes

# the ten Secrets — see docs/SECRETS.md
./dev-secrets.sh staging                  # LOCAL clusters only; refuses others
# ...or, for a real environment:
../bootstrap/seal.sh staging-data pg-jeiger-api username=... password=...

./02-deploy.sh staging
./03-verify.sh staging
```

Every script is idempotent: running it twice does the same thing as running it
once and prints what it skipped.

---

## Layout

|                           |                                                                                           |
| ------------------------- | ----------------------------------------------------------------------------------------- |
| `versions.env`            | every pin, with where it came from. Nothing else names a version.                         |
| `lib.sh`                  | sources `../bootstrap/lib/common.sh` rather than copying it                               |
| `01-install-operators.sh` | CloudNativePG, the Barman Cloud plugin, the StorageClass, the sysctl assertion            |
| `02-deploy.sh <env>`      | `kubectl apply -k` + the OpenSearch chart, then waits for everything                      |
| `03-verify.sh <env>`      | the acceptance checks, as something that runs. `--quick` skips the backup and the restore |
| `04-backup-now.sh <env>`  | an on-demand base backup, and the WAL switch that makes it restorable                     |
| `dev-secrets.sh <env>`    | generated Secrets, local clusters only                                                    |
| `base/`                   | the manifests that are the same in both environments                                      |
| `overlays/<env>/`         | sizes, replica counts, heaps, anti-affinity strictness                                    |
| `values/`                 | the OpenSearch chart's values, shared + per environment                                   |
| `images/`                 | the PostGIS operand image JEIGER builds and why                                           |
| `docs/`                   | `SECRETS.md`, `RUNBOOK.md`, `PITR.md`                                                     |
| `evidence/`               | the committed acceptance transcript                                                       |

**kustomize for the hand-written stores, Helm for OpenSearch.** The differences
between environments are a dozen numbers across five workloads, which `envsubst`
does not scale to and duplicated overlays drift on. OpenSearch is a chart
because the security plugin's one-time bootstrap into `.opendistro_security` is
the one thing here worth not hand-rolling.

---

## The five decisions worth knowing before editing anything

**PostgreSQL is CloudNativePG, not a StatefulSet and not Bitnami.** ADR-044 §1
has the evidence; the short version is that `bitnami/postgresql` publishes only
a rolling `latest` tag on Docker Hub now and the free mirror is frozen, which
makes CLAUDE.md's "pin exact versions" and "no unresolved advisories" rules
unsatisfiable at once.

**The operand image is built here.** There is no current PostGIS image for
CloudNativePG — the community one is from August 2025, PostgreSQL 17.5, on a
Debian release the project itself discontinued. `images/postgis.Dockerfile`
explains it, and fails its own build if any of the four extensions JEIGER's
migrations need is missing.

**Backups go through the CNPG-I Barman Cloud plugin**, not
`.spec.backup.barmanObjectStore`, which CloudNativePG deprecated in 1.26.

**Redis has an HAProxy in front of it** because `apps/api` reads a single
`REDIS_URL` and ioredis has no Sentinel URL form. Sentinel decides the failover;
HAProxy asks each node `role:master` and routes to the one that says yes. The
alternative — teaching `RedisRegistry` about Sentinel — is an `apps/api` change
and is recorded as an open question in PRD §12.

**Cassandra's log tables have no TTL, and that is deliberate.** PDD §20 asks for
"strict TTLs on logs", and PRD §12 questions 16, 61, 68 and 85 each record, with
reasons, that `notification_log`, `product_action_log`, `user_audit_trail`,
`analytics_events` and the message tables carry `default_time_to_live = 0` —
with P89 owning retention. Inventing a number here would silently expire
evidence of what the platform sent and what an administrator did. What P37
delivers instead is the operational half of that mitigation: three nodes, a
weekly repair, nightly snapshots.

---

## What is NOT proven

`03-verify.sh` runs against a real cluster and the transcript is in `evidence/`.
Three things it cannot show, all named in `docs/RUNBOOK.md` as well:

- **The backups are not off-cluster yet.** MinIO runs beside the databases it
  backs up. The bucket replication to Contabo Object Storage is written down and
  unconfigured, because the credentials do not exist yet. A nightly restore that
  passes for a year says nothing about the day the cluster is gone.
- **Anti-affinity is `preferred` in staging and `required` in production**, and
  only the first has been exercised: the verification cluster is one node.
- **No Cassandra snapshot has been restored.** The CronJob is proven to take
  them; putting one back is a documented manual sequence, not an automated one.
