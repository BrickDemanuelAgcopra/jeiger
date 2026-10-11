#!/usr/bin/env bash
# Deploy the data stores for one environment.
#
#   ./02-deploy.sh staging
#   ./02-deploy.sh prod
#   ./02-deploy.sh staging --no-wait     # apply and return
#
# Order matters here in a way it does not in most of infra/k8s, and each step
# says why. Idempotent throughout.

set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

require_cmd kubectl helm

WAIT=1
ENV_ARG=''
for arg in "$@"; do
  case "$arg" in
    --no-wait) WAIT=0 ;;
    staging | prod) ENV_ARG="$arg" ;;
    *) die "unknown argument: $arg" ;;
  esac
done
require_env_arg "$ENV_ARG"

printf 'JEIGER — data stores, %s\n' "$JEIGER_ENV"
printf '================================\n\n'
printf 'context:    %s\n' "$(kube config current-context 2>/dev/null || printf '(in-cluster)')"
printf 'namespaces: %s, %s\n\n' "$DATA_NS" "$RESTORE_NS"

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
for secret in pg-jeiger-api pg-jeiger-worker pg-jeiger-indexer pg-jeiger-game \
  minio-root object-store-credentials media-object-credentials \
  cassandra-credentials redis-credentials opensearch-credentials; do
  kube -n "$DATA_NS" get secret "$secret" >/dev/null 2>&1 || missing+=("${DATA_NS}/${secret}")
done
kube -n "$RESTORE_NS" get secret object-store-credentials >/dev/null 2>&1 ||
  missing+=("${RESTORE_NS}/object-store-credentials")
# The registry credential, when the overlay pulls a private image (production:
# the operand images live on GHCR, TASK-096c). Asked of the overlay rather than
# of the environment name, so a staging overlay that starts pulling from GHCR is
# held to the same check.
if grep -rqs 'name: ghcr-pull' "$OVERLAY_DIR"; then
  for ns in "$DATA_NS" "$RESTORE_NS"; do
    kube -n "$ns" get secret ghcr-pull >/dev/null 2>&1 || missing+=("${ns}/ghcr-pull")
  done
fi
if ((${#missing[@]})); then
  die "these Secrets do not exist yet:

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
redis_secret_version="$(kube -n "$DATA_NS" get secret redis-credentials \
  -o jsonpath='{.metadata.resourceVersion}')"
kube -n "$DATA_NS" patch deployment redis-haproxy --type=merge -p "$(
  printf '{"spec":{"template":{"metadata":{"annotations":{"jeiger.com/redis-credentials-version":"%s"}}}}}' \
    "$redis_secret_version"
)" >/dev/null
skip "redis-haproxy pinned to redis-credentials@${redis_secret_version}"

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
printf '\n'

# ---------------------------------------------------------------------------
log '5. OpenSearch (Helm)'
# ---------------------------------------------------------------------------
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

helm_install "$OPENSEARCH_RELEASE" "opensearch/${OPENSEARCH_CHART_NAME}" \
  "$OPENSEARCH_CHART_VERSION" "$DATA_NS" \
  --values "$(hostpath "${DATA_DIR}/values/opensearch.values.yaml")" \
  --values "$(hostpath "${DATA_DIR}/values/opensearch.${JEIGER_ENV}.values.yaml")"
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
kube -n "$DATA_NS" rollout status deployment/redis-haproxy --timeout=300s

log '   OpenSearch'
kube -n "$DATA_NS" rollout status "statefulset/${OPENSEARCH_STS}" --timeout=1200s

log '   provisioning Jobs'
for job in minio-provision cassandra-init; do
  if ! kube -n "$DATA_NS" wait --for=condition=Complete "job/${job}" --timeout=2400s; then
    printf '\n'
    warn "the ${job} Job did not complete. Its log:"
    kube -n "$DATA_NS" logs "job/${job}" --tail=60 2>&1 | sed 's/^/    /' >&2 || true
    die "${job} failed."
  fi
done
printf '\n'

log "${JEIGER_ENV} data stores are up. Verify them:"
printf '\n  ./03-verify.sh %s\n\n' "$JEIGER_ENV"
