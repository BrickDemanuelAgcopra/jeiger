# ADR-045 — One chart for eight deployables, KEDA for queue depth, and the migration that gates the rollout

- **Status:** Accepted
- **Date:** 2026-09-12
- **Task:** P38 · TASK-038
- **Refs:** PDD §16 (Containers, Kubernetes, CI/CD) · CLAUDE.md (Kubernetes, Docker,
  Security & infrastructure, GitHub Actions) · ADR-043 (the cluster and its ingress
  annotations) · ADR-044 (the stores these connect to) ·
  `infra/helm/jeiger/`, `infra/k8s/bootstrap/values/keda.values.yaml`

## Context

P36 built the cluster and P37 the data plane. Nothing deployed the **application**:
`infra/docker/images.json` names eight images and there was no way to run one on the
cluster. P36's own notes end with the two labels it left for this task
(`jeiger.app/public`, `jeiger.app/data-client`) and P37's with "`pnpm db:migrate` has not
run against the cluster — P38's pre-deploy job owns that".

PDD §16 asks for four things this record decides: one image per deployable, "HPA on CPU +
queue depth", "PodDisruptionBudgets for API and game server", and "database migrations
run as pre-deploy jobs".

---

## 1. One chart whose templates range over a map of deployables

**Decision.** A single application chart at `infra/helm/jeiger`, not an umbrella of eight
subcharts and not a library chart.

Eight subcharts would be eight copies of the same Deployment differing by one `image:`
line, each with its own version to bump in lockstep; a library chart would add a second
package to release alongside. One `_helpers.tpl` plus one `range` per resource kind gives
the same result, and it makes P59's real Colyseus server a values edit rather than a new
chart.

**Resources are named after the image, not the release.** `API_INTERNAL_URL` is
`http://api-core.<ns>.svc…`, and a Service whose name moved with the release name would
make that URL depend on what somebody typed after `helm install`. One release per
namespace is the model, and the namespace is the scope that `helm lint`'s usual objection
to fixed names is about.

---

## 2. A deployable declares the NAMES of its environment variables, never their values

**Decision.** `values.yaml` gives each deployable `configKeys`, `runtimeKeys` and
`secretKeys` — lists of keys. `_helpers.tpl` derives every config value from `global`,
`hosts` and `stores`; the secret keys are looked up in a Secret an operator sealed.

This is the load-bearing idea in the chart, and it buys three things:

- `apps/api/test/infra/helm-chart.test.ts` compares those lists against `ENV_SCHEMAS` in
  `@jeiger/config` on every `pnpm test` — in both directions. A variable a deployable's
  schema requires and the chart omits fails a unit test rather than a pod; a variable the
  schema does not declare cannot be smuggled in; and nothing written with `secret()` in
  `env.schema.ts` may appear as a ConfigMap key.
- A `configKey` the helper cannot derive stops `helm template` with `fail` and the key's
  name. A ConfigMap rendered with a missing value boots a pod that fails its own zod
  validation minutes later, with a message about the schema rather than about the chart.
- Nothing secret is in the repository and the _shape_ of the configuration still is.

**One Secret per deployable, and one database role per deployable.** The indexer has no
business holding a Stripe key, which is the argument `env.schema.ts` already makes about
its own per-deployable schemas. It costs sixteen SealedSecrets across two environments;
`infra/helm/jeiger/docs/SECRETS.md` produces all of them from one script.

---

## 3. KEDA, not prometheus-adapter, for the queue-depth half of the autoscaling

**Decision.** KEDA 2.20.2 as a fourth cluster add-on. The three BullMQ workers get a
`ScaledObject` with a `cpu` trigger and one `redis` trigger per queue they drain; the
request-driven surfaces get a plain `autoscaling/v2` HPA.

The alternative is `prometheus-adapter` serving `external.metrics.k8s.io`, which needs a
Prometheus that does not exist until **P40** _and_ an exporter publishing BullMQ depth
that does not exist at all — two new components before one number. KEDA's `redis` scaler
reads `jeiger:bull:<queue>:wait` directly (BullMQ's own key, from `QUEUE_KEY_PREFIX`),
and a `ScaledObject` **creates and owns an HPA**, so PDD §16's "HPA on CPU + queue depth"
is satisfied by a single object per worker.

**Both triggers, because each covers the other's blind spot.** A worker's CPU is not its
backlog: one blocked on a slow SMTP relay is idle and behind at the same time, and an HPA
watching CPU would scale it _down_. Queue depth alone misses the opposite case — a small
backlog of expensive jobs (a transcode, a full erasure) that pins the CPU.

**`wait`, not `delayed`.** `delayed` is full of jobs that are not due yet — the `billing`
queue's normal state, by design — and scaling on it would run six replicas all night for
a dunning retry scheduled for Thursday.

**`colyseus` is not autoscaled at all.** A room is state bound to a pod and a scale-down
would end matches in progress. P59 owns what draining a room means.

The cost of KEDA is a namespace, a quota, two NetworkPolicy rules and §4.

---

## 4. KEDA's operator is restricted to Secrets in its own namespace, which forces a ClusterTriggerAuthentication

**Decision.** `permissions.operator.restrict.secret: true`, and therefore a
**Cluster**TriggerAuthentication per environment whose one-key Secret lives in `keda`.

The chart's default gives the KEDA operator `list` and `watch` on secrets **cluster-wide**.
`list` on secrets returns their contents, so the default posture hands the autoscaler
every database password, every Stripe key, every CSRF secret and the PII encryption key
on the cluster — in order to read one Redis password. That is not a trade worth making
for the convenience of a namespaced `TriggerAuthentication`.

With the restriction on, the operator may read Secrets only in `keda`, so the one Secret
it needs goes there and the authentication object becomes cluster-scoped. Its name
carries the environment because `staging-data` and `prod-data` have different Redis
passwords. `06-verify.sh` now asserts both halves — that the operator _cannot_ list
secrets cluster-wide and _can_ read them in `keda` — so a values edit that silently
restored the default fails a check rather than going unnoticed.

What remains, and it is worth stating plainly: the KEDA operator holds one Redis password
and can open a socket to the Redis HAProxy on 6379. That is the price, it is bounded, and
the NetworkPolicy naming it is scoped to those pods and that port.

---

## 5. Three ordered containers for the migration, and a hook that a failure stops

**Decision.** `pre-install,pre-upgrade` Job at hook weight 0, running `db:migrate` and
`db:migrate:cql` as initContainers and `db:migrate:search` as the main container.

Containers in a pod start in parallel; initContainers do not. Two initContainers plus the
main container is the only way to get ordered steps inside one pod, and unlike
`sh -c 'a && b && c'` it gives each step its own name and its own log —
`kubectl logs job/jeiger-migrate -c migrate-cassandra` is the Cassandra step and nothing
else, and `kubectl describe` names the step that stopped.

`db:migrate:search` is new. The OpenSearch index templates were applied only at _boot_,
by whichever pod started first, and anything racing it loses: an index created a second
earlier inherits no mapping, `dynamic: 'strict'` never takes effect, and the first
document with an unexpected field is accepted rather than rejected. A pre-deploy step
fixes it. It builds `IndexerModule` because the mapping is not static — it reads
`search.synonyms` and `search.vector` out of the `config` table — which is also why it
runs last.

**`hook-delete-policy: before-hook-creation`, not `hook-succeeded`.** A failed migration
is the one whose logs somebody needs.

**`ALLOW_REMOTE_MIGRATIONS=true` on that Job and nowhere else.** The guard exists because
`DATABASE_URL` is one stale shell export away from production; in-cluster the host is
correctly not local, so the documented escape hatch is set by the one workload that is an
operator stating an intention. A chart test asserts it appears in no other template.

**Its ServiceAccount and ConfigMap are hook copies.** Helm applies hooks before the
release's ordinary resources, so a hook naming `api-core`'s ServiceAccount would, on a
first install, reference an object that does not exist yet — and the error points at the
name rather than at the ordering. The Secrets need no copy: this chart does not create
them.

---

## 6. A Job syncs the store CAs, because a certificate copied by hand once is wrong the day it rotates

**Decision.** A `pre-install,pre-upgrade` hook at weight −10 copies `pg-jeiger-ca` and
`opensearch-ca` out of `<env>-data` into a ConfigMap in the release namespace.

P37's `SECRETS.md` ends with exactly this gap: the application needs the CA that signs
PostgreSQL's and OpenSearch's server certificates, both are Secrets in another namespace,
and a Secret cannot be read across namespaces. The obvious alternative is a `kubectl get
… | kubectl apply -` in the runbook, run once at bootstrap — fine until a CA is rotated,
at which point every pod's next restart fails TLS and a two-year-old copy is the reason.

Its ServiceAccount may `get` **exactly two named Secrets** in the data namespace — not
`list`, which on secrets returns every database password in the platform. It is also the
only pod in this chart that mounts a token, and the only one labelled
`jeiger.app/kube-api: "true"`, which is the new NetworkPolicy's selector: P36's app
namespaces deny egress to every private range, and the API server is inside one.

---

## 7. What running it changed, which is the argument for running it

Five things, none visible from the manifests.

1. **`ContentModule` imported `EnvModule`**, which is `api-core`'s
   `ConfigModule.forRoot(apiEnvSchema)`. Every process importing that module — including
   `api-worker` and `indexer` — was therefore validated against a contract it never
   agreed to, and both refused to boot demanding `COLYSEUS_URL` and `MAPS_PROVIDER`. The
   fix is a deletion: every env module is `@Global()`, so `inject: [EnvService]` with no
   `imports` is all that was needed, which is what `DatabaseModule`, `QueueModule` and
   `LoggingModule` already do. `test/worker-env.test.ts` now sweeps for it.
2. **The same factory called `env.get('MEDIA_TMP_DIR')`**, and `EnvService.get` is
   `getOrThrow`. `mediaEnv` is deliberately absent from two of the three schemas that
   import `ContentModule`, so the indexer died on a variable it has no use for.
   `env.optional` says the true thing.
3. **`indexerEnvSchema` was missing `storageEnv` and `authEnv` outright.**
   `IndexerModule` imports the `@Global()` `InfraModule`, which builds a
   `StorageService`, and `IdentityModule`, which builds `KeyMaterial` — so the process
   reads `S3_BUCKET_PRIVATE` and `PII_ENCRYPTION_KEY_PATH` at boot whatever the schema
   says. The two groups were established by running `dist/indexer.js` with one added at a
   time, not guessed, and `pnpm --filter api env:probe` is that measurement made
   repeatable. **The `authEnv` half is more privilege than a search worker should hold**
   and is recorded as an open question: the fix is `IdentityModule` not constructing key
   material with no consumer, which is an `apps/api` change.
4. **The app namespaces' `limits.cpu` quotas could not accommodate a rolling upgrade.**
   The chart rolls with `maxUnavailable: 0, maxSurge: 1` and a `helm upgrade` rolls all
   eight deployables at once, so the peak is the floor plus one pod per deployable — 31
   against a ceiling of 24 in `prod`, 10 against 8 in `staging`. Raised to 32 and 12 with
   the arithmetic written beside each; `requests.cpu` is deliberately unchanged, because
   that is the number that reserves hardware and bounds the autoscalers.
5. **The `helm test` hook failed four milliseconds in**, because a pod's iptables rules
   are programmed a moment after its container starts and this container's first
   instruction is a connection. A smoke test that fails on a cold network stack is a
   flaky release gate, which is worse than no gate. It retries now, bounded at a minute.

KEDA also warned that `pollingInterval` and `cooldownPeriod` do nothing above
`minReplicaCount: 0`. `cooldownPeriod` is gone; `pollingInterval` stayed and
`useCachedMetrics` turned it into a real knob — the HPA asks for every metric every 15
seconds, so nine queue triggers on `api-worker` were thirty-six `LLEN` calls a minute
against the Redis that also carries every session.

---

## Consequences

- `deploy.yml` (P39) calls one command per environment. Rollback is `helm rollback`, and
  the migration hook does **not** run in reverse — a schema change that cannot be rolled
  forward is a migration design problem, not a deployment one.
- The chart creates no Secret and never will. A missing one is
  `CreateContainerConfigError`, which `NOTES.txt` names.
- Adding a deployable is a values entry and an `images.json` row; the chart test asserts
  the two agree, including the port.
- KEDA is now a cluster dependency. A cluster without its CRDs cannot install this chart
  at all — which `06-verify.sh` checks before anyone finds out from a deploy.
- The snapshots in `infra/helm/jeiger/snapshots/` are part of the review surface: a
  one-line values change that alters four hundred lines of manifest is visible before it
  reaches a cluster.

## References

- `infra/helm/jeiger/` — the chart, `README.md`, `docs/SECRETS.md`, `verify.sh`,
  `evidence/acceptance.txt`
- `infra/k8s/bootstrap/values/keda.values.yaml` · `versions.env` · `06-verify.sh`
- `apps/api/test/infra/helm-chart.test.ts` · `apps/api/scripts/env-contract-probe.mjs`
- KEDA: ScaledObject spec and the Redis Lists scaler, `keda.sh/docs/2.20`
- CloudNativePG certificate alternative names (`GetClusterAltDNSNames`), which is why
  `global.clusterDomain` must stay `cluster.local` unless the operator is told otherwise
