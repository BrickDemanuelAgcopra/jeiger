#!/usr/bin/env bash
# Deploy the data stores for one environment.
#
#   ./02-deploy.sh staging
#   ./02-deploy.sh prod
#   ./02-deploy.sh staging --no-wait     # apply and return
#   ./02-deploy.sh staging --skip-opensearch   # leave the OpenSearch release alone
#   ./02-deploy.sh staging --allow-unheld-roll # roll Cassandra/Redis without a partition hold
#   ./02-deploy.sh staging --opensearch-only   # the OpenSearch release alone (its own window)
#
# Order matters here in a way it does not in most of infra/k8s, and each step
# says why. Idempotent throughout.

set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

require_cmd kubectl helm

WAIT=1
SKIP_OPENSEARCH=0
ALLOW_UNHELD_ROLL=0
OPENSEARCH_ONLY=0
ENV_ARG=''
for arg in "$@"; do
  case "$arg" in
    --no-wait) WAIT=0 ;;
    --skip-opensearch) SKIP_OPENSEARCH=1 ;;
    --allow-unheld-roll) ALLOW_UNHELD_ROLL=1 ;;
    --opensearch-only) OPENSEARCH_ONLY=1 ;;
    staging | prod) ENV_ARG="$arg" ;;
    *) die "unknown argument: $arg" ;;
  esac
done
require_env_arg "$ENV_ARG"
((OPENSEARCH_ONLY && SKIP_OPENSEARCH)) && die '--opensearch-only and --skip-opensearch contradict each other.'

printf 'JEIGER — data stores, %s\n' "$JEIGER_ENV"
printf '================================\n\n'
printf 'context:    %s\n' "$(kube config current-context 2>/dev/null || printf '(in-cluster)')"
printf 'namespaces: %s, %s\n' "$DATA_NS" "$RESTORE_NS"

# What this run applies, against what the namespace says was applied last, and
# — wherever git can answer — every file under infra/k8s/data that differs.
# Read it BEFORE going on: on 2026-10-14 a Cassandra-only change also rolled
# OpenSearch, for a values.yaml change nobody had diffed (TASK-108t).
SOURCE="$(source_commit)"
LAST_DATA="$(applied_commit "$DATA_APPLIED_ANNOTATION")"
LAST_OPENSEARCH="$(applied_commit "$OPENSEARCH_APPLIED_ANNOTATION")"
printf 'applying:   %s\n' "$SOURCE"
printf 'last:       overlay %s, OpenSearch %s\n\n' \
  "${LAST_DATA:-(never stamped)}" "${LAST_OPENSEARCH:-(never stamped)}"
case "$SOURCE" in
  unknown) warn 'no commit is known for these files: export them with `git archive <sha>`, or run from a clone' ;;
  *+dirty) warn 'these files have uncommitted changes; the stamp will say so' ;;
esac
for last in $(printf '%s\n' "$LAST_DATA" "$LAST_OPENSEARCH" | sort -u); do
  if git -C "$DATA_DIR" rev-parse --verify -q "${last}^{commit}" >/dev/null 2>&1; then
    printf 'changed under infra/k8s/data since %s:\n' "$last"
    git -C "$DATA_DIR" diff --stat "$last" -- . | sed 's/^/  /'
  else
    printf 'to see what changed since %s, in a clone:\n  git diff --stat %s %s -- infra/k8s/data\n' \
      "$last" "$last" "${SOURCE%+dirty}"
  fi
done
printf '\n'

# ---------------------------------------------------------------------------
log '1. prerequisites'
# ---------------------------------------------------------------------------
kube get crd clusters.postgresql.cnpg.io >/dev/null 2>&1 ||
  die 'CloudNativePG is not installed. Run ./01-install-operators.sh first.'
kube get crd objectstores.barmancloud.cnpg.io >/dev/null 2>&1 ||
  die 'the Barman Cloud plugin is not installed. Run ./01-install-operators.sh first.'
kube get storageclass "$STORAGE_CLASS" >/dev/null 2>&1 ||
  die "StorageClass ${STORAGE_CLASS} is missing. Run ./01-install-operators.sh first."

# Every Secret, named, before anything is applied. A missing one produces a pod
# stuck in `CreateContainerConfigError` — which says the Secret's name and
# nothing about which of eight it is or what belongs in it.
missing=()
# need <namespace> <secret> <key>... — the Secret exists AND carries every key a
# workload reads. Existence alone let a Secret without METRICS_PASSWORD through
# (TASK-096c, prod operator on #13): OpenSearch and its exporter would have sat
# in CreateContainerConfigError and the waits below would have timed out on it.
need() {
  local ns="$1" secret="$2" key keys
  shift 2
  if ! keys="$(kube -n "$ns" get secret "$secret" -o 'go-template={{range $k, $v := .data}}{{$k}}{{"\n"}}{{end}}' 2>/dev/null)"; then
    missing+=("${ns}/${secret}")
    return
  fi
  for key in "$@"; do
    grep -qxF "$key" <<<"$keys" || missing+=("${ns}/${secret} (no key ${key})")
  done
}
for role in api worker indexer game; do need "$DATA_NS" "pg-jeiger-${role}" username password; done
need "$DATA_NS" minio-root MINIO_ROOT_USER MINIO_ROOT_PASSWORD
need "$DATA_NS" object-store-credentials ACCESS_KEY_ID ACCESS_SECRET_KEY
need "$RESTORE_NS" object-store-credentials ACCESS_KEY_ID ACCESS_SECRET_KEY
need "$DATA_NS" media-object-credentials S3_ACCESS_KEY_ID S3_SECRET_ACCESS_KEY
need "$DATA_NS" cassandra-credentials SUPERUSER_PASSWORD API_PASSWORD WORKER_PASSWORD INDEXER_PASSWORD GAME_PASSWORD
need "$DATA_NS" redis-credentials REDIS_PASSWORD
need "$DATA_NS" opensearch-credentials ADMIN_PASSWORD API_PASSWORD INDEXER_PASSWORD METRICS_PASSWORD
# The registry credential, when the overlay pulls a private image (production:
# the operand images live on GHCR, TASK-096c). Asked of the overlay rather than
# of the environment name, so a staging overlay that starts pulling from GHCR is
# held to the same check.
if grep -rqs 'name: ghcr-pull' "$OVERLAY_DIR"; then
  for ns in "$DATA_NS" "$RESTORE_NS"; do
    need "$ns" ghcr-pull .dockerconfigjson
  done
fi
if ((${#missing[@]})); then
  die "these Secrets are missing or incomplete:

$(printf '  %s\n' "${missing[@]}")

Create them with ../bootstrap/seal.sh (see docs/SECRETS.md), or — on a local
cluster only — with ./dev-secrets.sh ${JEIGER_ENV}."
fi
skip 'every Secret present'

# The operand image, because a `Cluster` that references a missing image sits in
# ImagePullBackOff and reports itself as merely "Setting up primary".
if [[ $JEIGER_ENV == 'staging' ]]; then
  skip "operand image ${POSTGIS_IMAGE_NAME}:${POSTGIS_IMAGE_TAG} — build it with
    ./images/build-postgis.sh --load-local   (or --push <registry>)"
fi
printf '\n'

# --opensearch-only (TASK-108v) applies the OpenSearch release and nothing else:
# no hold check, no Job deletion, no overlay apply, no overlay stamp — so an
# OpenSearch window cannot also move another store, and a change waiting for a
# Cassandra or Redis window cannot ride along in it.
if ((OPENSEARCH_ONLY)); then
  log '1b-4. --opensearch-only: the guard, the Jobs, the overlay and its stamp are skipped'
  printf '\n'
else
  # ---------------------------------------------------------------------------
  log '1b. a quorum store rolls only under a partition hold'
  # ---------------------------------------------------------------------------
  # Before anything changes: refuse a pod-template change to Cassandra or Redis
  # whose StatefulSet is not held (TASK-108u; lib.sh, require_held_roll).
  ALLOW_UNHELD_ROLL="$ALLOW_UNHELD_ROLL" require_held_roll "$CASSANDRA_STS" 'app.kubernetes.io/name=cassandra,app.kubernetes.io/component=database'
  ALLOW_UNHELD_ROLL="$ALLOW_UNHELD_ROLL" require_held_roll "$REDIS_STS" 'app.kubernetes.io/name=redis,app.kubernetes.io/component=cache'
  printf '\n'

  # ---------------------------------------------------------------------------
  log '2. re-runnable Jobs are removed before the apply'
  # ---------------------------------------------------------------------------
  # A Job's pod template is immutable, so `kubectl apply` over a changed one
  # fails, and over an unchanged one does nothing — which means a rotated
  # credential or an edited grant would never reach the store. Deleting them first
  # is what makes "apply the directory" actually converge. Both scripts are
  # written to converge rather than to create, so re-running them is cheap.
  for job in minio-provision cassandra-init; do
    if kube -n "$DATA_NS" get job "$job" >/dev/null 2>&1; then
      kube -n "$DATA_NS" delete job "$job" --wait=true --timeout=120s >/dev/null
      skip "removed the previous ${job} Job"
    fi
  done
  printf '\n'

  # ---------------------------------------------------------------------------
  log '3. applying the overlay'
  # ---------------------------------------------------------------------------
  kube apply --server-side --force-conflicts --field-manager=jeiger-data \
    -k "$(hostpath "$OVERLAY_DIR")"
  printf '\n'

  # ---------------------------------------------------------------------------
  log '4. rollouts the apply does not trigger by itself'
  # ---------------------------------------------------------------------------
  # The proxies render their configuration — including the Redis password — at
  # startup, from the Secret. Updating a Secret does not restart a pod, so without
  # this a rotated password leaves both proxies authenticating their health checks
  # with the old one, marking every backend down, and taking Redis away from the
  # platform at the exact moment somebody believes they have improved its
  # security. Stamping the Secret's resourceVersion onto the pod template makes
  # the rotation a rollout.
  #
  # Production has no proxies (one Redis, no Sentinel: ADR-178, TASK-235), so
  # there is nothing to pin there. The Redis pod itself reads the password at
  # startup, as it always has.
  if ((EXPECT_REDIS_SENTINEL)); then
    redis_secret_version="$(kube -n "$DATA_NS" get secret redis-credentials \
      -o jsonpath='{.metadata.resourceVersion}')"
    kube -n "$DATA_NS" patch deployment redis-haproxy --type=merge -p "$(
      printf '{"spec":{"template":{"metadata":{"annotations":{"jeiger.com/redis-credentials-version":"%s"}}}}}' \
        "$redis_secret_version"
    )" >/dev/null
    skip "redis-haproxy pinned to redis-credentials@${redis_secret_version}"
  else
    skip "${JEIGER_ENV} runs one Redis with no redis-haproxy; nothing to pin"
  fi

  # The ObjectStore's `instanceSidecarConfiguration` is the other one. It is read
  # by the barman sidecar INSIDE each PostgreSQL pod, so a change to it — a
  # resource limit, an environment value — reaches nothing until the instances
  # are recreated. CloudNativePG's own documentation says it "could generate a
  # rollout"; in practice it does not always, and the failure mode is a cluster
  # still running the old limits while the manifest says otherwise.
  #
  # `cnpg.io/restartedAt` is what `kubectl cnpg restart` sets, and the operator
  # handles it properly: replicas first, then a switchover, so the rollout costs a
  # few seconds of primary downtime rather than a restart of the database serving
  # traffic. Stamped only when the ObjectStore's generation has moved.
  object_store_generation="$(kube -n "$DATA_NS" get objectstore "$PG_OBJECT_STORE" \
    -o jsonpath='{.metadata.generation}' 2>/dev/null || printf '0')"
  applied_generation="$(kube -n "$DATA_NS" get cluster "$PG_CLUSTER_NAME" \
    -o jsonpath='{.metadata.annotations.jeiger\.com/object-store-generation}' 2>/dev/null || printf '')"
  if [[ $object_store_generation != "$applied_generation" ]]; then
    kube -n "$DATA_NS" annotate cluster "$PG_CLUSTER_NAME" \
      "cnpg.io/restartedAt=$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
      "jeiger.com/object-store-generation=${object_store_generation}" \
      --overwrite >/dev/null
    log "   ObjectStore generation ${object_store_generation}: rolling the PostgreSQL instances"
  else
    skip "ObjectStore unchanged (generation ${object_store_generation}); no rollout needed"
  fi
  stamp_applied "$DATA_APPLIED_ANNOTATION" "$SOURCE"
  skip "${DATA_NS}: ${DATA_APPLIED_ANNOTATION}=${SOURCE}"
  printf '\n'
fi

# ---------------------------------------------------------------------------
log '5. OpenSearch (Helm)'
# ---------------------------------------------------------------------------
# `--skip-opensearch` leaves the release exactly as it is, so a change to the
# other stores does not also roll the search cluster.
if ((SKIP_OPENSEARCH)); then
  skip '--skip-opensearch: the OpenSearch release is left as it is'
else
  # After the kustomize apply, because the chart mounts `opensearch-node-tls` and
  # `opensearch-admin-tls`, which cert-manager issues from the Certificates the
  # overlay just created. A pod whose Secret does not exist yet stays in
  # `ContainerCreating` rather than failing, so this waits for the certificates
  # instead of racing them.
  for certificate in opensearch-ca opensearch-node opensearch-admin; do
    retry 60 5 -- kube -n "$DATA_NS" wait --for=condition=Ready \
      "certificate/${certificate}" --timeout=10s >/dev/null ||
      die "certificate ${certificate} was not issued. cert-manager's log says why:
    kubectl -n ${CERT_MANAGER_NAMESPACE} logs deploy/cert-manager --tail=50"
  done
  skip 'three certificates issued'

  helm repo add opensearch "$OPENSEARCH_CHART_REPO" --force-update >/dev/null
  helm repo update opensearch >/dev/null

  # 30 minutes and no automatic rollback (TASK-108t). A 3-node roll has each
  # node rejoin and its shards recover before the next goes. On staging-data
  # (2026-10-14) the roll had not finished at 10 minutes (`Ready: 2/3, context
  # deadline exceeded`; why is not yet established), and --rollback-on-failure
  # then rolled all three AGAIN. If it fails now, it stops with the cluster as
  # the roll left it, and the operator chooses:
  #   helm -n <ns> history opensearch;  helm -n <ns> rollback opensearch <rev>
  HELM_TIMEOUT=30m HELM_ROLLBACK_ON_FAILURE=0 \
    helm_install "$OPENSEARCH_RELEASE" "opensearch/${OPENSEARCH_CHART_NAME}" \
    "$OPENSEARCH_CHART_VERSION" "$DATA_NS" \
    --values "$(hostpath "${DATA_DIR}/values/opensearch.values.yaml")" \
    --values "$(hostpath "${DATA_DIR}/values/opensearch.${JEIGER_ENV}.values.yaml")"
  stamp_applied "$OPENSEARCH_APPLIED_ANNOTATION" "$SOURCE"
  skip "${DATA_NS}: ${OPENSEARCH_APPLIED_ANNOTATION}=${SOURCE}"
fi
printf '\n'

if ((!WAIT)); then
  log '--no-wait: applied. Check progress with ./03-verify.sh'
  exit 0
fi

# ---------------------------------------------------------------------------
log '6. waiting'
# ---------------------------------------------------------------------------
# Longest first, in parallel with nothing: these come up in their own time and
# the waits are sequential only so the output is readable. Cassandra is the slow
# one — three nodes bootstrapping in sequence.
if ((!OPENSEARCH_ONLY)); then
  log '   MinIO'
  kube -n "$DATA_NS" rollout status statefulset/minio --timeout=300s

  log '   PostgreSQL'
  # `kubectl wait` on a CNPG Cluster: the operator sets a `Ready` condition once
  # the cluster is healthy, which is later than "the pods are Running" — a primary
  # that is still restoring or still running postInitApplicationSQL is neither.
  retry 120 10 -- kube -n "$DATA_NS" wait --for=condition=Ready \
    "cluster/${PG_CLUSTER_NAME}" --timeout=20s >/dev/null ||
    die "the PostgreSQL cluster did not become ready. What the operator thinks:
    kubectl -n ${DATA_NS} describe cluster ${PG_CLUSTER_NAME}"
  kube -n "$DATA_NS" get cluster "$PG_CLUSTER_NAME"

  log '   Cassandra'
  kube -n "$DATA_NS" rollout status "statefulset/${CASSANDRA_STS}" --timeout=1800s

  log '   Redis'
  kube -n "$DATA_NS" rollout status "statefulset/${REDIS_STS}" --timeout=600s
  if ((EXPECT_REDIS_SENTINEL)); then
    kube -n "$DATA_NS" rollout status deployment/redis-haproxy --timeout=300s
  fi
fi

if ((!SKIP_OPENSEARCH)); then
  log '   OpenSearch'
  kube -n "$DATA_NS" rollout status "statefulset/${OPENSEARCH_STS}" --timeout=1200s
fi

if ((!OPENSEARCH_ONLY)); then
  log '   provisioning Jobs'
  for job in minio-provision cassandra-init; do
    if ! kube -n "$DATA_NS" wait --for=condition=Complete "job/${job}" --timeout=2400s; then
      printf '\n'
      warn "the ${job} Job did not complete. Its log:"
      kube -n "$DATA_NS" logs "job/${job}" --tail=60 2>&1 | sed 's/^/    /' >&2 || true
      die "${job} failed."
    fi
  done
fi
printf '\n'

if ((OPENSEARCH_ONLY)); then
  # Only OpenSearch was applied and waited for; the other stores were not
  # looked at, so saying they are up would be a claim this run never checked.
  log "${JEIGER_ENV} OpenSearch is up. Verify it:"
else
  log "${JEIGER_ENV} data stores are up. Verify them:"
fi
printf '\n  ./03-verify.sh %s\n\n' "$JEIGER_ENV"
