#!/usr/bin/env bash
# Shared setup for infra/k8s/data. Sourced, never executed.
#
# It is deliberately thin: everything general — log/skip/warn/die, require_cmd,
# verify_sha256, fetch_verified, retry, kube, apply_manifest, wait_rollout,
# helm_install, confirm_destructive, hostpath, arch — already exists in
# ../bootstrap/lib/common.sh and is reused rather than copied. Two copies of a
# `kube()` wrapper eventually disagree about which kubeconfig wins, and the one
# that disagrees is the one somebody is debugging at the time.
#
# So this file adds exactly three things: the data-layer version pins, DATA_DIR,
# and the environment argument every script here takes.

set -euo pipefail

DATA_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
readonly DATA_DIR

# common.sh sets BOOTSTRAP_DIR relative to itself and sources
# ../bootstrap/versions.env, so k3s, Helm, cert-manager and Sealed Secrets pins
# are in scope here too — which is what lets 01-install-operators.sh assert that
# cert-manager is installed before the Barman plugin needs it.
# shellcheck source=../bootstrap/lib/common.sh
source "${DATA_DIR}/../bootstrap/lib/common.sh"

# shellcheck source=versions.env
set -a
source "${DATA_DIR}/versions.env"
set +a

# ---------------------------------------------------------------------------
# Git Bash argument mangling
# ---------------------------------------------------------------------------
# MSYS rewrites any ARGUMENT that looks like a Unix path into a Windows one
# before the process sees it. That is right for `kubectl apply -f /c/dev/...`
# — which is what `hostpath()` in common.sh handles explicitly — and wrong for
# everything this directory does with `kubectl exec`, where the path belongs to
# a Linux container:
#
#   kubectl exec pod -- curl --cacert /usr/share/opensearch/config/certs/ca.crt
#     -> curl: (77) error adding trust anchors from file:
#        C:/Program Files/Git/usr/share/opensearch/config/certs/ca.crt
#
# Disabling it wholesale is safe here because nothing in infra/k8s/data relies
# on the rewrite: every path that has to reach a Windows binary already goes
# through `hostpath`, which calls cygpath itself. On Linux both variables are
# simply ignored.
if [[ ${OSTYPE-} == msys* || ${OSTYPE-} == cygwin* ]]; then
  export MSYS_NO_PATHCONV=1
  export MSYS2_ARG_CONV_EXCL='*'
fi

# ---------------------------------------------------------------------------
# The environment argument
# ---------------------------------------------------------------------------
# Every deploy and verify script takes `staging` or `prod` and derives the three
# namespace names from it. Derived rather than passed, because a script that
# accepts a namespace can be pointed at the wrong one, and the whole point of
# P36's label pairing is that no rule and no operator names a namespace twice.
#
#   <env>          the application namespace (P38's charts live here)
#   <env>-data     PostgreSQL, Cassandra, Redis, OpenSearch, MinIO
#   <env>-restore  the scratch namespace backup-verify restores into, which
#                  holds nothing between runs
require_env_arg() {
  local value="${1-}"
  case "$value" in
    staging | prod) ;;
    '') die "usage: $(basename "$0") <staging|prod>" ;;
    *) die "unknown environment '${value}'. Expected staging or prod." ;;
  esac

  JEIGER_ENV="$value"
  DATA_NS="${value}-data"
  RESTORE_NS="${value}-restore"
  OVERLAY_DIR="${DATA_DIR}/overlays/${value}"
  export JEIGER_ENV DATA_NS RESTORE_NS OVERLAY_DIR
}

# The names the manifests use. Changing one of these means changing a manifest
# too, so they are here to be *read* by the scripts, not to parameterise
# anything: a script that greps for `pg-jeiger` should not have the string in
# three places.
#
# P40 added a repo-wide `shellcheck` gate to CI and these are the only warnings it
# found here: SC2034, "appears unused". They are used — by 02-deploy.sh,
# 03-verify.sh and 04-backup-now.sh, which source this file — and shellcheck
# analyses one file at a time so it cannot see that. One directive, one statement.
#
# shellcheck disable=SC2034
readonly PG_CLUSTER_NAME='pg-jeiger' PG_DATABASE='jeiger'   PG_OBJECT_STORE='pg-backups' PG_RESTORE_CLUSTER='pg-restore-verify'   MINIO_BUCKET_BACKUPS='pg-backups' CASSANDRA_STS='cassandra'   REDIS_STS='redis' OPENSEARCH_STS='opensearch-cluster-master'

# wait_for <namespace> <condition> <resource> [timeout]
#
# `kubectl wait` fails immediately if the object does not exist yet, which on a
# freshly applied manifest is a race rather than a failure — so this retries
# until the object appears and only then waits on the condition.
wait_for() {
  local ns="$1" condition="$2" resource="$3" timeout="${4-600s}"
  retry 60 5 -- kube -n "$ns" get "$resource" >/dev/null 2>&1 ||
    die "${resource} never appeared in ${ns}"
  kube -n "$ns" wait --for="$condition" "$resource" --timeout="$timeout"
}
