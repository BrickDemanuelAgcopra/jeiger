#!/usr/bin/env bash
# Everything cluster-wide that the data stores need, installed once per cluster.
#
#   ./01-install-operators.sh
#
#   1. assert the prerequisites P36 left behind (namespaces, cert-manager)
#   2. assert vm.max_map_count on every node — OpenSearch cannot start without
#      it and the chart's own workarounds are rejected by `restricted`
#   3. the `jeiger-data` StorageClass
#   4. the CloudNativePG operator (Helm)
#   5. the Barman Cloud plugin (a checksummed manifest)
#
# Idempotent, like everything in infra/k8s: running it twice does the same thing
# as running it once and prints what it skipped.

set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

require_cmd kubectl helm curl

printf 'JEIGER — data-store operators\n'
printf '=============================\n\n'
printf 'context: %s\n\n' "$(kube config current-context 2>/dev/null || printf '(in-cluster)')"

# ---------------------------------------------------------------------------
log '1. prerequisites from infra/k8s/bootstrap'
# ---------------------------------------------------------------------------
for ns in prod staging prod-data staging-data prod-restore staging-restore; do
  kube get namespace "$ns" >/dev/null 2>&1 ||
    die "namespace ${ns} does not exist. Run infra/k8s/bootstrap/03-apply-cluster-config.sh
first — it creates the namespaces, the quotas and the NetworkPolicies these
stores depend on."
done
skip 'six namespaces present'

# The Barman Cloud plugin authenticates to the operator with mTLS certificates
# cert-manager issues, and the OpenSearch certificates come from it too. Without
# it both fail in ways that point at the wrong component.
kube -n "$CERT_MANAGER_NAMESPACE" get deployment cert-manager >/dev/null 2>&1 ||
  die "cert-manager is not installed in ${CERT_MANAGER_NAMESPACE}. Run
infra/k8s/bootstrap/04-install-addons.sh first: the Barman Cloud plugin and the
OpenSearch certificates both require it."
retry 30 5 -- kube -n "$CERT_MANAGER_NAMESPACE" wait --for=condition=Available \
  deployment/cert-manager deployment/cert-manager-webhook --timeout=30s >/dev/null ||
  die 'cert-manager is installed but not Available.'
skip 'cert-manager available'

# ---------------------------------------------------------------------------
log '2. vm.max_map_count on every node'
# ---------------------------------------------------------------------------
# Asserted rather than set, because the two ways a pod can set it are both
# rejected by the `restricted` Pod Security Standard the data namespaces
# enforce: an unsafe sysctl in the pod's securityContext, and a privileged
# initContainer. It is a host setting, and
# infra/k8s/bootstrap/01-harden-vps.sh persists it.
#
# Checked with a Job rather than by SSH, so it reports what the KUBELET sees
# rather than what an operator's shell does.
readonly SYSCTL_JOB=jeiger-sysctl-check
kube -n staging delete job "$SYSCTL_JOB" --ignore-not-found --wait=true >/dev/null 2>&1 || true
cat <<EOF | kube apply -f - >/dev/null
apiVersion: batch/v1
kind: Job
metadata:
  name: ${SYSCTL_JOB}
  namespace: staging
spec:
  backoffLimit: 0
  ttlSecondsAfterFinished: 300
  template:
    spec:
      restartPolicy: Never
      securityContext:
        runAsNonRoot: true
        runAsUser: 65532
        runAsGroup: 65532
        seccompProfile:
          type: RuntimeDefault
      containers:
        - name: check
          image: ${KUBECTL_IMAGE}
          command: [/bin/sh, -c, 'cat /proc/sys/vm/max_map_count']
          securityContext:
            allowPrivilegeEscalation: false
            readOnlyRootFilesystem: true
            capabilities:
              drop: [ALL]
          resources:
            requests: { cpu: 10m, memory: 32Mi }
            limits: { cpu: 100m, memory: 64Mi }
EOF
if kube -n staging wait --for=condition=Complete "job/${SYSCTL_JOB}" --timeout=120s >/dev/null 2>&1; then
  observed="$(kube -n staging logs "job/${SYSCTL_JOB}" | tr -d '[:space:]')"
  if ((observed >= OPENSEARCH_VM_MAX_MAP_COUNT)); then
    skip "vm.max_map_count = ${observed} (need ${OPENSEARCH_VM_MAX_MAP_COUNT})"
  else
    die "vm.max_map_count is ${observed}; OpenSearch needs at least
${OPENSEARCH_VM_MAX_MAP_COUNT} and will exit at startup with
\"max virtual memory areas vm.max_map_count [${observed}] is too low\".

Fix it on every node, permanently:

  echo 'vm.max_map_count=${OPENSEARCH_VM_MAX_MAP_COUNT}' | sudo tee /etc/sysctl.d/99-jeiger.conf
  sudo sysctl --system

infra/k8s/bootstrap/01-harden-vps.sh does this; a node added later needs it too."
  fi
else
  warn "could not read vm.max_map_count (the check Job did not complete).
OpenSearch may fail to start. Job log:"
  kube -n staging logs "job/${SYSCTL_JOB}" 2>&1 | sed 's/^/    /' >&2 || true
fi
kube -n staging delete job "$SYSCTL_JOB" --ignore-not-found --wait=false >/dev/null 2>&1 || true
printf '\n'

# ---------------------------------------------------------------------------
log '3. the jeiger-data StorageClass'
# ---------------------------------------------------------------------------
# A StorageClass's provisioner, parameters, reclaimPolicy and volumeBindingMode
# are immutable, so a changed manifest has to be reported rather than applied
# over: server-side apply would reject it with a conflict that reads like an
# ownership problem.
if kube get storageclass "$STORAGE_CLASS" >/dev/null 2>&1; then
  existing_policy="$(kube get storageclass "$STORAGE_CLASS" -o jsonpath='{.reclaimPolicy}')"
  if [[ $existing_policy != 'Retain' ]]; then
    die "StorageClass ${STORAGE_CLASS} exists with reclaimPolicy=${existing_policy}.
That field is immutable. A class that deletes a volume when its PVC goes is not
one a database may use — delete the class and re-run this script (existing
PersistentVolumes keep the policy they were created with)."
  fi
  skip "StorageClass ${STORAGE_CLASS} present (Retain)"
else
  apply_manifest "${DATA_DIR}/manifests/00-storageclass.yaml"
fi
printf '\n'

# ---------------------------------------------------------------------------
log '4. CloudNativePG operator'
# ---------------------------------------------------------------------------
# The namespace is labelled before the chart creates it, for the reason
# 00-namespaces.yaml gives: Pod Security admission labels are not retroactive,
# and a namespace Helm creates arrives with none.
kube create namespace "$CNPG_NAMESPACE" --dry-run=client -o yaml | kube apply -f - >/dev/null
kube label namespace "$CNPG_NAMESPACE" \
  jeiger.app/tier=platform \
  pod-security.kubernetes.io/enforce=restricted \
  "pod-security.kubernetes.io/enforce-version=${PSS_VERSION}" \
  pod-security.kubernetes.io/audit=restricted \
  "pod-security.kubernetes.io/audit-version=${PSS_VERSION}" \
  pod-security.kubernetes.io/warn=restricted \
  "pod-security.kubernetes.io/warn-version=${PSS_VERSION}" \
  --overwrite >/dev/null

helm repo add cnpg "$CNPG_CHART_REPO" --force-update >/dev/null
helm repo update cnpg >/dev/null

helm_install "$CNPG_RELEASE" "cnpg/${CNPG_CHART_NAME}" "$CNPG_CHART_VERSION" "$CNPG_NAMESPACE"

wait_rollout "$CNPG_NAMESPACE" deployment/cnpg-cloudnative-pg 300s

# The CRDs the manifests below need. A `kubectl apply` of a Cluster before the
# CRD is established fails with "no matches for kind", which reads like a typo.
for crd in clusters.postgresql.cnpg.io backups.postgresql.cnpg.io scheduledbackups.postgresql.cnpg.io; do
  retry 30 2 -- kube get crd "$crd" >/dev/null 2>&1 || die "CRD ${crd} never appeared"
done
skip 'CloudNativePG CRDs established'
printf '\n'

# ---------------------------------------------------------------------------
log '5. Barman Cloud plugin (CNPG-I)'
# ---------------------------------------------------------------------------
# Downloaded, checksummed, and only then applied. A manifest fetched straight
# into `kubectl apply` is a remote party choosing what runs in the cluster.
plugin_manifest="$(mktemp)"
trap 'rm -f "$plugin_manifest"' EXIT
fetch_verified "$BARMAN_PLUGIN_MANIFEST_URL" "$BARMAN_PLUGIN_MANIFEST_SHA256" "$plugin_manifest"

# It hard-codes `namespace: cnpg-system` and must live beside the operator; the
# assertion is here so a changed CNPG_NAMESPACE fails loudly rather than
# installing a plugin the operator cannot see.
[[ $CNPG_NAMESPACE == 'cnpg-system' ]] ||
  die "the Barman Cloud plugin manifest hard-codes namespace cnpg-system, but
CNPG_NAMESPACE is ${CNPG_NAMESPACE}. They have to be the same namespace."

apply_manifest "$plugin_manifest"
wait_rollout "$CNPG_NAMESPACE" deployment/barman-cloud 300s
retry 30 2 -- kube get crd objectstores.barmancloud.cnpg.io >/dev/null 2>&1 ||
  die 'CRD objectstores.barmancloud.cnpg.io never appeared'
skip 'Barman Cloud plugin installed'
printf '\n'

log 'operators ready. Next:'
cat <<EOF

  # once per cluster, per environment — see docs/SECRETS.md
  ./dev-secrets.sh staging          # LOCAL clusters only
  ../bootstrap/seal.sh ...          # staging and production

  ./images/build-postgis.sh --load-local
  ./02-deploy.sh staging
  ./03-verify.sh staging
EOF
