#!/usr/bin/env bash
# Drive the release pipeline through a real Kubernetes cluster, on a laptop.
#
#   infra/release/local/rehearse.sh          # the whole sequence
#   infra/release/local/rehearse.sh --down   # remove everything it created
#   infra/release/local/rehearse.sh --setup  # just the cluster-side plumbing
#
# ## What it proves, and why that is the interesting part
#
# `deploy.sh`'s job is to notice that a release is bad and put the previous one
# back. There is no way to know whether that works by reading it: the failure
# it handles is "every pod is ready and the application is wrong", which only
# happens against a cluster with a real chart, a real image and a real
# database. So this brings up all three and then breaks the release on purpose.
#
# Three sequences, in this order:
#
#   1. **A first install whose gate fails.** The one case where rolling back is
#      impossible, and the script has to say so instead of exiting 0.
#   2. **A release that works** — `v0.1.0-rc.1`, migration hook and all.
#   3. **A release that does not** — `v0.1.0-rc.2` with the gate failed on
#      purpose. Helm reports success, the smoke suite refuses it, `deploy.sh`
#      rolls back to `rc.1` and runs the gate AGAIN to prove the environment is
#      healthy on the old release.
#
# ## Prerequisites
#
#   pnpm infra:up                                 # the compose data plane
#   infra/k8s/bootstrap/local/k3s-up.sh           # a single-node k3s in Docker
#   infra/k8s/bootstrap/03-apply-cluster-config.sh
#   docker build -f infra/docker/api.Dockerfile --target api-core \
#     -t jeiger/api-core:v0.1.0-rc.1 .
#
# ## What it is NOT
#
# A test of production. `values-local.yaml` lists four deviations, `README.md`
# repeats them, and the one that matters most is that this data plane is
# docker-compose rather than `infra/k8s/data` — the two do not fit in 16 GiB of
# Docker together.

source "$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/lib.sh"

readonly LOCAL_DIR="${REPO_ROOT}/infra/release/local"
readonly OVERLAY="${LOCAL_DIR}/values-local.yaml"
readonly K3S_CONTAINER="${JEIGER_K3S_CONTAINER:-jeiger-k3s}"
readonly COMPOSE_PROJECT='jeiger-local'
readonly COMPOSE_NETWORK="${COMPOSE_PROJECT}_default"
readonly NS='staging'
readonly DATA_NS='staging-data'
readonly RELEASE='jeiger'
readonly TAG_GOOD='v0.1.0-rc.1'
readonly TAG_BAD='v0.1.0-rc.2'

DOWN=0
SETUP_ONLY=0
for arg in "$@"; do
  case "$arg" in
    --down) DOWN=1 ;;
    --setup) SETUP_ONLY=1 ;;
    *) die "unknown argument: ${arg}" ;;
  esac
done

require_cmd docker kubectl helm jq
docker() { MSYS_NO_PATHCONV=1 command docker "$@"; }

export KUBECONFIG="${KUBECONFIG:-${REPO_ROOT}/infra/k8s/bootstrap/local/.kubeconfig}"
kubectl get ns "$NS" >/dev/null 2>&1 ||
  die "namespace ${NS} is missing. Run infra/k8s/bootstrap/03-apply-cluster-config.sh first."

# ---------------------------------------------------------------------------
# --down
# ---------------------------------------------------------------------------

if ((DOWN)); then
  log 'uninstalling the release'
  helm uninstall "$RELEASE" -n "$NS" --wait 2>/dev/null || true
  log 'removing the rehearsal objects'
  kubectl delete -n "$NS" secret jeiger-key-material jeiger-api-core --ignore-not-found
  kubectl delete -n "$NS" networkpolicy rehearsal-allow-compose-egress --ignore-not-found
  for service in postgres cassandra redis opensearch minio; do
    kubectl delete -n "$DATA_NS" service "$service" --ignore-not-found
    kubectl delete -n "$DATA_NS" endpointslice "$service" --ignore-not-found
  done
  docker network disconnect "$COMPOSE_NETWORK" "$K3S_CONTAINER" 2>/dev/null || true
  log 'done. The cluster and the compose stack are still up; k3s-down.sh removes the cluster.'
  exit 0
fi

# ---------------------------------------------------------------------------
# The data plane, aliased
# ---------------------------------------------------------------------------

log 'connecting the cluster to the compose network'
if docker network inspect "$COMPOSE_NETWORK" --format '{{range .Containers}}{{.Name}} {{end}}' |
  grep -q "$K3S_CONTAINER"; then
  detail 'already connected'
else
  docker network connect "$COMPOSE_NETWORK" "$K3S_CONTAINER"
fi

subnet="$(docker network inspect "$COMPOSE_NETWORK" --format '{{range .IPAM.Config}}{{.Subnet}}{{end}}' | tr -d '\r')"
[[ -n $subnet ]] || die "cannot read the subnet of ${COMPOSE_NETWORK}."
detail "compose subnet ${subnet}"

# A Service with NO selector plus a hand-written EndpointSlice is the supported
# way to give an out-of-cluster address a cluster DNS name. The chart then needs
# no knowledge that its database is a container on a bridge network.
alias_store() { # alias_store <name> <container> <port>
  local name="$1" container="$2" port="$3" ip
  ip="$(docker inspect "$container" --format '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}' |
    tr ' ' '\n' | grep -E '^[0-9]+\.' | head -1)"
  [[ -n $ip ]] || die "container ${container} has no IPv4 address. Is \`pnpm infra:up\` running?"
  detail "${name} → ${ip}:${port}"
  kubectl apply -f - >/dev/null <<YAML
apiVersion: v1
kind: Service
metadata:
  name: ${name}
  namespace: ${DATA_NS}
  labels: {jeiger.com/rehearsal: "true"}
spec:
  ports:
    - {name: tcp, port: ${port}, targetPort: ${port}, protocol: TCP}
---
apiVersion: discovery.k8s.io/v1
kind: EndpointSlice
metadata:
  name: ${name}
  namespace: ${DATA_NS}
  labels:
    kubernetes.io/service-name: ${name}
    jeiger.com/rehearsal: "true"
addressType: IPv4
ports:
  - {name: tcp, port: ${port}, protocol: TCP}
endpoints:
  - addresses: ["${ip}"]
    conditions: {ready: true}
YAML
}

log 'aliasing the compose stack into staging-data'
alias_store postgres "${COMPOSE_PROJECT}-postgres" 5432
alias_store cassandra "${COMPOSE_PROJECT}-cassandra" 9042
alias_store redis "${COMPOSE_PROJECT}-redis" 6379
alias_store opensearch "${COMPOSE_PROJECT}-opensearch" 9200
alias_store minio "${COMPOSE_PROJECT}-minio" 9000

# DEVIATION 5, and the only one that touches a security control: P36's
# `allow-egress-to-data` permits egress to PODS in the data namespace, and
# these endpoints are not pods — they are addresses on a Docker bridge inside
# the range the `allow-egress-internet` policy deliberately excludes. On a real
# cluster this policy does not exist and must not.
log 'allowing egress to the compose subnet (rehearsal only)'
kubectl apply -f - >/dev/null <<YAML
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: rehearsal-allow-compose-egress
  namespace: ${NS}
  labels: {jeiger.com/rehearsal: "true"}
  annotations:
    jeiger.com/why: >-
      The rehearsal data plane is docker-compose, so its addresses are not pods
      and allow-egress-to-data cannot select them. Never apply this to a real
      cluster.
spec:
  podSelector: {}
  policyTypes: [Egress]
  egress:
    - to: [{ipBlock: {cidr: ${subnet}}}]
YAML

# ---------------------------------------------------------------------------
# The secrets the chart reads and never creates
# ---------------------------------------------------------------------------

log 'creating the rehearsal secrets'
keys="${REPO_ROOT}/apps/api/.keys"
[[ -f ${keys}/jwt.key && -f ${keys}/pii.key ]] ||
  die "no key material in ${keys}. Run: pnpm --filter api keys:dev"

# The SAME pii.key the compose database was encrypted with. A different one
# would decrypt nothing and every blind-index lookup would miss, which reads
# like an empty database rather than a wrong key.
kubectl create secret generic jeiger-key-material -n "$NS" \
  --from-file="jwt.key=${keys}/jwt.key" \
  --from-file="jwt.pub=${keys}/jwt.pub" \
  --from-file="pii.key=${keys}/pii.key" \
  --dry-run=client -o yaml | kubectl apply -f - >/dev/null

# `envFrom` puts the Secret after the ConfigMap, so a key in both resolves to
# the Secret. OPENSEARCH_USERNAME is here for exactly that reason: the chart
# derives `jeiger_api`, and the compose OpenSearch only has `admin`.
kubectl create secret generic jeiger-api-core -n "$NS" \
  --from-literal='DATABASE_URL=postgresql://jeiger_api:local_dev_pg_api@postgres.staging-data.svc.cluster.local:5432/jeiger?uselibpqcompat=true&sslmode=require' \
  --from-literal='REDIS_URL=redis://:local_dev_redis@redis.staging-data.svc.cluster.local:6379' \
  --from-literal='CASSANDRA_PASSWORD=local_dev_cassandra_api' \
  --from-literal='OPENSEARCH_USERNAME=admin' \
  --from-literal='OPENSEARCH_PASSWORD=Local_dev_opensearch_1!' \
  --from-literal='S3_ACCESS_KEY_ID=jeiger_app' \
  --from-literal='S3_SECRET_ACCESS_KEY=local_dev_minio_app' \
  --from-literal='NOTIFICATION_UNSUBSCRIBE_SECRET=rehearsal_unsubscribe_secret_0123456789' \
  --from-literal='STRIPE_SECRET_KEY=sk_test_rehearsal' \
  --from-literal='STRIPE_WEBHOOK_SECRET=whsec_rehearsal' \
  --from-literal='STRIPE_CONNECT_CLIENT_ID=ca_rehearsal' \
  --from-literal='TWILIO_ACCOUNT_SID=ACrehearsal00000000000000000000000' \
  --from-literal='TWILIO_AUTH_TOKEN=rehearsal_twilio_token' \
  --from-literal='TWILIO_MESSAGING_SERVICE_SID=MGrehearsal00000000000000000000000' \
  --dry-run=client -o yaml | kubectl apply -f - >/dev/null

# ---------------------------------------------------------------------------
# The images
# ---------------------------------------------------------------------------

log 'loading the images into the cluster'
docker image inspect "jeiger/api-core:${TAG_GOOD}" >/dev/null 2>&1 ||
  die "jeiger/api-core:${TAG_GOOD} is not built. See the header."
# The second release is the same bits under another tag. The rehearsal is about
# what the pipeline does when a gate fails, not about what changed in the code.
docker tag "jeiger/api-core:${TAG_GOOD}" "jeiger/api-core:${TAG_BAD}"
for tag in "$TAG_GOOD" "$TAG_BAD"; do
  if docker exec "$K3S_CONTAINER" ctr -n k8s.io images ls -q |
    tr -d '\r' | grep -qx "docker.io/jeiger/api-core:${tag}"; then
    detail "${tag} already in containerd"
  else
    detail "importing ${tag}"
    docker save "jeiger/api-core:${tag}" |
      docker exec -i "$K3S_CONTAINER" ctr -n k8s.io images import --digests=false -
  fi
done

if ((SETUP_ONLY)); then
  log 'setup done'
  exit 0
fi

# ---------------------------------------------------------------------------
# The three sequences
# ---------------------------------------------------------------------------

deploy() {
  "${REPO_ROOT}/infra/release/deploy.sh" \
    --environment staging --tag "$1" --values "$OVERLAY" --timeout 10m "${@:2}"
}

export SMOKE_ALLOW_ANONYMOUS=true

printf '\n%s================ 1. a first install whose gate fails ================%s\n' "$C_YELLOW" "$C_OFF"
helm uninstall "$RELEASE" -n "$NS" --wait 2>/dev/null || true
if deploy "$TAG_GOOD" --fail-smoke; then
  die 'the first install reported success with a failing gate.'
fi
detail 'exit non-zero, and the release was left in place for diagnosis — correct'
helm history "$RELEASE" -n "$NS" || true
helm uninstall "$RELEASE" -n "$NS" --wait >/dev/null

printf '\n%s================ 2. %s, a release that works ================%s\n' "$C_YELLOW" "$TAG_GOOD" "$C_OFF"
deploy "$TAG_GOOD" || die "${TAG_GOOD} did not install cleanly."
helm history "$RELEASE" -n "$NS"

printf '\n%s================ 3. %s, a release that does not ================%s\n' "$C_YELLOW" "$TAG_BAD" "$C_OFF"
if deploy "$TAG_BAD" --fail-smoke; then
  die "${TAG_BAD} reported success with a failing gate."
fi

printf '\n%s==>%s what the cluster is running now:\n' "$C_GREEN" "$C_OFF"
kubectl get deploy -n "$NS" -o jsonpath='{range .items[*]}{.metadata.name}{"\t"}{.spec.template.spec.containers[0].image}{"\n"}{end}'
helm history "$RELEASE" -n "$NS"

printf '\n%s==>%s rehearsal complete. `--down` removes what it created.\n' "$C_GREEN" "$C_OFF"
