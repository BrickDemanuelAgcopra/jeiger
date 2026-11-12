# `infra/helm/jeiger` — the application plane

P38 · TASK-038 · PDD §16 · ADR-045

The chart that deploys the eight images of `infra/docker/images.json` onto the
cluster `infra/k8s/bootstrap` built and the stores `infra/k8s/data` runs. It is
what `deploy.yml` (P39) will call.

```sh
helm upgrade --install jeiger infra/helm/jeiger \
  --namespace staging -f infra/helm/jeiger/values-staging.yaml \
  --set global.tag=v0.1.0-rc.1 \
  --wait --rollback-on-failure --timeout 15m
```

`global.env` and `global.tag` have no default, so the command above fails with a
message naming what is missing rather than installing something into the wrong
namespace with the wrong image.

## What it renders

|                          | `api-core` | `api-worker`          | `notification-worker` | `indexer`            | `colyseus` | `web-consumer` | `web-business` | `web-admin`   |
| ------------------------ | ---------- | --------------------- | --------------------- | -------------------- | ---------- | -------------- | -------------- | ------------- |
| Deployment               | ✅         | ✅                    | ✅                    | ✅                   | ✅         | ✅             | ✅             | ✅            |
| Service                  | ✅         | —                     | —                     | —                    | ✅         | ✅             | ✅             | ✅            |
| Ingress                  | `api.`     | —                     | —                     | —                    | `game.`    | apex           | `business.`    | `admin.`      |
| Probes                   | Terminus   | —                     | —                     | —                    | —          | `/api/health`  | `/api/health`  | `/api/health` |
| Autoscaling              | HPA (cpu)  | KEDA (cpu + 9 queues) | KEDA (cpu + 5 queues) | KEDA (cpu + 1 queue) | —          | HPA (cpu)      | HPA (cpu)      | —             |
| PDB                      | staging    | —                     | —                     | —                    | staging    | staging        | —              | —             |
| `jeiger.com/public`      | ✅         | —                     | —                     | —                    | ✅         | ✅             | ✅             | ✅            |
| `jeiger.com/data-client` | ✅         | ✅                    | ✅                    | ✅                   | ✅         | —              | —              | —             |

Plus, before any of it: the **store-CA sync** hook and the **migration** hook. 63 objects in
staging, 56 in production — `snapshots/` is the exact list. Production is one node (ADR-178 §2):
one replica each, autoscalers between 1 and 2, no PodDisruptionBudget and no topology spread
(`values-prod.yaml`); the rolling update is `maxSurge: 1, maxUnavailable: 0` everywhere.

## One chart, not eight

The templates range over `.Values.deployables`. Eight subcharts would be eight
copies of the same Deployment differing by one `image:` line, each needing its
own version bump; a library chart would add a second package to release in
lockstep. One `_helpers.tpl` plus one `range` per resource kind means P59's real
Colyseus server is a values edit rather than a new chart.

The Deployment, Service and ConfigMap are named after the **image**, not the
release: `API_INTERNAL_URL` is `http://api-core.<ns>.svc…`, and a Service whose
name moved with the release name would make that URL depend on what somebody
typed after `helm install`. One release per namespace is the model.

## The idea worth understanding before editing

**A deployable declares the NAMES of the environment variables it needs, never
their values.**

```yaml
api-core:
  configKeys: [NODE_ENV, PORT, OPENSEARCH_URL, …] # derived in _helpers.tpl
  runtimeKeys: [NODE_EXTRA_CA_CERTS] # Node's own, not the app's
  secretKeys: [DATABASE_URL, STRIPE_SECRET_KEY, …] # looked up in a sealed Secret
```

Three things fall out of that:

- **`apps/api/test/infra/helm-chart.test.ts` compares those lists against
  `ENV_SCHEMAS` in `@jeiger/config` on every `pnpm test`.** A variable added to
  a deployable's schema and forgotten here fails a unit test, not a pod at 3 am.
  It also asserts the converse — a key the schema does not declare cannot be
  smuggled into a ConfigMap, and nothing declared with `secret()` in
  `env.schema.ts` may ever be a ConfigMap key.
- **A `configKey` the helper cannot derive stops `helm template`** with a
  message naming the key. A ConfigMap rendered with a missing value would boot
  a pod that fails its own zod validation several minutes later, with an error
  about the schema rather than about the chart.
- **Nothing secret is in this repository, and the shape of the configuration
  still is.** `docs/SECRETS.md` has the `seal.sh` recipes.

Each deployable gets its own Secret and its own database role. `indexer` has no
business holding a Stripe key.

## The two pre-install hooks, in the order they run

```
-20  ServiceAccount + two narrow Roles for the CA sync
-10  Job  jeiger-store-ca    copies pg-jeiger-ca and opensearch-ca out of <env>-data
 -5  ServiceAccount + ConfigMap for the migration Job
  0  Job  jeiger-migrate     db:migrate -> db:migrate:cql -> db:migrate:search
```

Then, and only then, the Deployments.

**The migration's ServiceAccount and ConfigMap are hook copies on purpose.**
Helm applies hooks before the release's ordinary resources, so a hook naming
`api-core`'s ServiceAccount would, on a first install, reference an object that
does not exist yet — and the error points at the name rather than at the
ordering. The Secrets need no copy: this chart does not create them.

**The migration runs as three containers, not one `sh -c 'a && b && c'`.**
Containers in a pod start in parallel; initContainers do not. Two initContainers
plus the main container is the only way to get ordered steps in one pod, and it
buys `kubectl logs job/jeiger-migrate -c migrate-cassandra` — one step, one log,
and `kubectl describe` naming the step that stopped.

**`ALLOW_REMOTE_MIGRATIONS=true` is set on that Job and on nothing else.**
`migration-target.guard.ts` refuses a non-local `DATABASE_URL` because that
variable is one stale shell export away from pointing at production; in-cluster
the host is correctly not local, so the guard's documented escape hatch is set
by the one workload that is an operator stating an intention. The chart test
asserts it appears nowhere else.

**The CA sync is a Job rather than a documented `kubectl` one-liner** because a
CA is rotated eventually, and a copy made by hand two years ago is the reason
every pod's next restart fails TLS. It runs on every release and fails the
deploy rather than surfacing as `unable to verify the first certificate` an hour
later. Its ServiceAccount may `get` exactly two named Secrets in `<env>-data` —
not `list`, which on secrets returns their contents.

## Autoscaling: KEDA for queues, a plain HPA for requests

PDD §16 asks for "HPA on CPU + queue depth". ADR-045 records the choice; the
short version is that `prometheus-adapter` needs a Prometheus that does not
exist until P40 _and_ an exporter publishing BullMQ depth that does not exist at
all, while KEDA's `redis` scaler reads `jeiger:bull:<queue>:wait` directly and a
`ScaledObject` creates and owns an HPA — so one object carries both.

A worker's CPU is **not** its backlog: one blocked on a slow SMTP relay is idle
and behind at the same time, and an HPA watching CPU would scale it _down_. So
the workers get both triggers and KEDA takes the maximum. The request-driven
surfaces get a plain `autoscaling/v2` HPA, which needs only the metrics-server
k3s bundles.

`colyseus` is not autoscaled at all: a room is state bound to a pod, and a
scale-down would end matches. P59 owns what draining a room means.

## Running the checks

```sh
./verify.sh                 # helm lint + rendered-output snapshot diff, both envs
./verify.sh --update        # after an intended change
./verify.sh --dry-run       # + helm install --dry-run=server against $KUBECONFIG
pnpm --filter api exec vitest run --project unit helm-chart   # the values/schema
                                                              # invariants, no helm needed
```

`snapshots/` holds the committed output. `helm lint` says the chart renders and
the YAML parses; it says nothing about _what_ was rendered, so removing
`jeiger.com/data-client` from every pod or changing a probe path lints
perfectly. The snapshot is the diff a reviewer actually reads.

CI runs the offline half in the `helm` job. `--dry-run=server` is the P38
acceptance criterion and needs a cluster.

## Known gaps, written down rather than hidden

- **`CDN_BASE_URL` points at a host nothing serves.** The `media-public` bucket
  is in the data namespace, which no Ingress may reach, and `provision.sh` sets
  `anonymous none` on it because the design is a CDN that authenticates to
  MinIO. No CDN is provisioned. The name is set so nothing has to be re-sealed
  when one exists. PRD §12.
- **`NEXT_PUBLIC_*` are build-time.** `web.Dockerfile` takes them as build
  arguments and Next.js inlines them into the client bundle, so one image cannot
  serve both environments' browsers. Setting them here governs only the server
  half. PRD §12.
- **`www.jeiger.com` is served, not redirected.** DNS.md calls it a redirect to
  the apex; a 301 needs either a `server-snippets` annotation (snippets are off
  on the controller, deliberately) or a `redirects()` entry in
  `apps/web/next.config.ts`, which is where it belongs. PRD §12.
- **`colyseus` answers 502 until P59.** The placeholder process listens on
  nothing. The Service and the sticky-cookie Ingress are wired and reviewable
  now so P59 replaces a process rather than a deployment.
- **The replica counts and HPA maxima are an assumption** on top of PRD §12
  question 188's quota assumption — no document gives JEIGER an expected request
  rate. The arithmetic is at the bottom of each values file, including the part
  where production's ceiling deliberately exceeds its ResourceQuota.
