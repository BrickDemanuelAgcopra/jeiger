# `infra/release/local` — rehearsing a release without a VPS

P39 · TASK-039 · ADR-046 · `docs/RELEASE.md`

```sh
pnpm infra:up                                              # the data plane
infra/k8s/bootstrap/local/k3s-up.sh                        # a cluster
infra/k8s/bootstrap/03-apply-cluster-config.sh             # namespaces, quotas, netpols
docker build -f infra/docker/api.Dockerfile --target api-core \
  -t jeiger/api-core:v0.1.0-rc.1 .

export KUBECONFIG=$PWD/infra/k8s/bootstrap/local/.kubeconfig
infra/release/local/rehearse.sh
infra/release/local/rehearse.sh --down
```

## Why it exists

`infra/release/deploy.sh` has one job that cannot be verified by reading it:
noticing that a release is bad **after Helm has reported success**, and putting
the previous one back. That failure — every pod ready, every probe green, the
application wrong — only happens against a real cluster running a real image
against a real database. So this builds all three and then breaks the release
on purpose.

Three sequences, in order:

1. **A first install whose gate fails.** The one case where rolling back is
   impossible. The script has to say so and leave the release for diagnosis,
   rather than exiting 0 or uninstalling a namespace's objects on its own
   judgement.
2. **`v0.1.0-rc.1`, which works.** Migration hook, rollout, smoke.
3. **`v0.1.0-rc.2`, which does not** — `--fail-smoke`. Helm reports success,
   the gate refuses it, `deploy.sh` rolls back to `rc.1` and runs the gate
   **again** to prove the environment is healthy on the old release.

P38 built the same harness, threw it away, and its evidence file has been the
only record since. This one is committed.

## Deviations — the reason this is a rehearsal, not a test of production

The data plane is the `infra/local` docker-compose stack rather than P37's
`infra/k8s/data`: the two do not fit in 16 GiB of Docker together. Everything
below follows from that, and each is marked in `values-local.yaml` where it is
set.

1. **No store-CA sync hook.** It copies two Secrets out of `<env>-data`, and a
   compose stack has no Secrets. The hook is code-reviewed rather than
   executed — so its RBAC and its JSONPath are not proven here either.
2. **No KEDA.** Its CRDs are a cluster add-on and the three workers that use it
   are switched off.
3. **`OPENSEARCH_TLS_REJECT_UNAUTHORIZED=false`**, and no
   `DATABASE_SSL_CA_PATH`. Both certificates are issued for `localhost` and
   cannot match a cluster service name. The connections are still TLS — the
   compose `pg_hba` rejects plaintext — but they are not _verified_.
4. **Only `api-core` is deployed.** The three web images need a `next build`
   each; the workers would add three pods to a single-node cluster and cover
   nothing the pipeline does not already exercise. `smoke.sh` discovers what is
   deployed from the chart's labels, so it checks exactly what is there.
5. **A NetworkPolicy that must never reach a real cluster.**
   `rehearsal-allow-compose-egress` permits egress from `staging` to the Docker
   bridge subnet. P36's `allow-egress-to-data` selects _pods_ in the data
   namespace, and these endpoints are not pods — they are addresses inside the
   range `allow-egress-internet` deliberately excludes. `rehearse.sh --down`
   removes it.
6. **Both releases are the same image under two tags.** The rehearsal is about
   what the pipeline does when a gate fails, not about what changed in the
   code.
7. **`SMOKE_ALLOW_ANONYMOUS=true`.** No smoke accounts are seeded, so the gate
   runs its negative variants: an unknown address still resolves the blind
   index against PostgreSQL and still spends an Argon2 hash, so the 401 proves
   that path — it just does not prove that a real session comes back.

## What it does prove

- the chart installs and upgrades under Pod Security `restricted`, with P36's
  NetworkPolicies enforced by a real policy controller;
- the **migration hook gates the rollout** — `db:migrate`, `db:migrate:cql`,
  `db:migrate:search` in order, against a real PostgreSQL, Cassandra and
  OpenSearch;
- `/health/ready` reports all four stores up through the aliased Services;
- `smoke.sh` refuses a release whose pods run the wrong tag, and its checks run
  through `kubectl port-forward` with no DNS anywhere;
- **the rollback**, end to end, with `helm history` showing `Rollback to 1` and
  the pods back on the previous image.

## The whole fleet — P41b · TASK-041b

`values-local.yaml` deploys `api-core` alone, because P39 was about `deploy.sh`
noticing a bad release and putting the previous one back, and one pod rehearses
that. P41's first staging RELEASE is the other half, and a release of one ninth
of the platform is not one.

```sh
infra/release/local/build-fleet.sh v0.1.0        # eight images -> containerd
infra/release/local/fleet-secrets.sh             # the eight Secrets the chart reads
infra/release/deploy.sh --environment staging --tag v0.1.0 \
  --values infra/release/local/values-local.yaml \
  --values infra/release/local/values-fleet.yaml
infra/release/local/e2e-against-staging.sh       # the three Playwright suites
```

`values-fleet.yaml` restates none of the four deviations above; it changes only
what "all eight are deployed" requires, and keeps ingress and autoscaling off for
a reason rather than by inheritance — the `nginx-ingress` and `keda` namespaces
on this cluster are empty.

**Three more deviations, all in this layer:**

8. **The three web images are built for the REAL staging hosts** and are
   therefore deployed to be _checked_, not browsed. `next build` inlines
   `NEXT_PUBLIC_*`, so a browser on a port-forwarded pod sends
   `Origin: http://127.0.0.1:PORT` while the bundle believes it is
   `https://staging.jeiger.app`, and `assertSameOrigin` refuses every mutation.
   `e2e-against-staging.sh` therefore serves the web tier locally from
   `.next/standalone` — the same artefact `web.Dockerfile` runs — against the
   deployed API.
9. **`fleet-secrets.sh` overrides `OPENSEARCH_USERNAME` to `admin`.** The chart
   derives `jeiger_api` / `jeiger_indexer` from `opensearchRole`, and the compose
   OpenSearch ships a single `admin`. Without it `db:migrate:search` fails the
   pre-upgrade hook with `Response Error`, which is what OpenSearch says for a
   401 and which names nothing.
10. **The Playwright suites can run at all only because the staging release is
    backed by the compose PostgreSQL.** All three call `databaseIsLocal()` and
    skip against a non-local `DATABASE_URL` — CLAUDE.md's rule, not defeated
    here. `127.0.0.1:5432` happens to be both local and the database the deployed
    API reads. On a real staging cluster they would skip, correctly.

## Cluster access, rehearsed in the same place

```sh
CI_GITHUB_REPOSITORY=<owner>/<repo> infra/k8s/bootstrap/07-ci-access.sh --local
CI_GITHUB_REPOSITORY=<owner>/<repo> infra/k8s/bootstrap/07-ci-access.sh --verify
```

The first installs the API server's GitHub JWT authenticator into the
k3s-in-Docker container and restarts it; the API server **refuses to start** on
a malformed one, so "it came back" is the check. The second runs the
authorisation matrix with SubjectAccessReviews, which need no token — it is the
half of the OIDC story that can be executed without GitHub.

What cannot be rehearsed here is a real GitHub OIDC token. What can be, and is:
that an anonymous request, a garbage bearer token and a correctly shaped but
unsigned GitHub token are all refused `401`.
