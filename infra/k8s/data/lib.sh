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

  # The topology each overlay deploys, stated once so 02-deploy.sh and
  # 03-verify.sh assert what the environment SHOULD run rather than whatever
  # happens to be running. Production is one EC2 host since ADR-178 (TASK-235):
  # one PostgreSQL instance, one Cassandra node at RF=1, one Redis with no
  # Sentinel and no HAProxy, one OpenSearch node. Staging keeps the three-node
  # layout. Change these together with overlays/<env>/data and
  # values/opensearch.<env>.values.yaml.
  case "$value" in
    prod)
      EXPECT_PG_INSTANCES=1
      EXPECT_CASSANDRA_NODES=1
      EXPECT_CASSANDRA_RF=1
      EXPECT_REDIS_NODES=1
      EXPECT_REDIS_SENTINEL=0
      EXPECT_OPENSEARCH_NODES=1
      ;;
    staging)
      EXPECT_PG_INSTANCES=2
      EXPECT_CASSANDRA_NODES=3
      EXPECT_CASSANDRA_RF=3
      EXPECT_REDIS_NODES=3
      EXPECT_REDIS_SENTINEL=1
      EXPECT_OPENSEARCH_NODES=3
      ;;
  esac
  export EXPECT_PG_INSTANCES EXPECT_CASSANDRA_NODES EXPECT_CASSANDRA_RF \
    EXPECT_REDIS_NODES EXPECT_REDIS_SENTINEL EXPECT_OPENSEARCH_NODES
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

# ---------------------------------------------------------------------------
# What is being applied, and what was applied last (TASK-108t)
# ---------------------------------------------------------------------------
# The namespace carries the last commit each half of 02-deploy.sh applied, so
# the next operator can diff ALL of infra/k8s/data against it before applying
# — the 2026-10-14 staging apply rolled OpenSearch for a values.yaml change
# nobody had diffed, because the review read base/ and overlays/ only.
# Used by 02-deploy.sh, which sources this file; shellcheck reads one file at a
# time and cannot see that. One directive, one statement, as above.
# shellcheck disable=SC2034
readonly DATA_APPLIED_ANNOTATION='jeiger.com/data-applied-sha' OPENSEARCH_APPLIED_ANNOTATION='jeiger.com/opensearch-applied-sha'

# source_commit — the commit these files came from. An export made with
# `git archive <sha>` carries it in SOURCE_COMMIT (export-subst, .gitattributes);
# a clone answers from git, marked +dirty when infra/k8s/data has local changes;
# anything else is `unknown`.
source_commit() {
  local recorded head
  recorded="$(tr -d '[:space:]' <"${DATA_DIR}/SOURCE_COMMIT" 2>/dev/null || true)"
  if [[ $recorded =~ ^[0-9a-f]{40}$ ]]; then
    printf '%s' "$recorded"
  elif head="$(git -C "$DATA_DIR" rev-parse --verify -q HEAD 2>/dev/null)"; then
    if [[ -n "$(git -C "$DATA_DIR" status --porcelain -- . 2>/dev/null)" ]]; then
      printf '%s+dirty' "$head"
    else
      printf '%s' "$head"
    fi
  else
    printf 'unknown'
  fi
}

# applied_commit <annotation> — what the namespace says was applied last, or
# nothing. A go-template's `index` takes the key as a string, dots and all (a
# jsonpath key would need its dots escaped, and bash 5.2's pattern replacement
# eats the backslash); a key that is absent from a map that exists prints
# `<no value>` (k3s v1.36.4, tested), which is read as "never stamped".
applied_commit() {
  local value
  value="$(kube get namespace "$DATA_NS" -o go-template="{{with .metadata.annotations}}{{index . \"$1\"}}{{end}}" 2>/dev/null || true)"
  [[ $value == '<no value>' ]] && value=''
  printf '%s' "$value"
}

# stamp_applied <annotation> <commit> — record a successful apply.
stamp_applied() {
  kube annotate namespace "$DATA_NS" --overwrite \
    "$1=$2" "${1%-sha}-at=$(date -u +%Y-%m-%dT%H:%M:%SZ)" >/dev/null
}

# ---------------------------------------------------------------------------
# A pod-template change to a quorum store rolls only under a hold (TASK-108u)
# ---------------------------------------------------------------------------
# On 2026-10-15 the staging apply for TASK-108q was run without the RUNBOOK's
# `partition` step, and Cassandra rolled unheld: OrderedReady gates each pod on
# Ready, not on the ring being whole, which is the 3x UN wait the procedure adds.
# So the apply now refuses, before it changes anything, when it would change the
# pod template of a StatefulSet that is not held.
#
# require_held_roll <statefulset> <label selector>
#   "Would change" is a server-side dry-run of the same apply 02-deploy.sh runs,
#   filtered to the StatefulSet's labels, compared with the live template (both
#   defaulted by the API server, so an unchanged template compares equal; proven
#   on k3s v1.36.4). "Held" is partition >= replicas. ALLOW_UNHELD_ROLL=1
#   (--allow-unheld-roll) is the deliberate way past it.
require_held_roll() {
  local sts="$1" selector="$2" live planned replicas partition hold
  live="$(kube -n "$DATA_NS" get statefulset "$sts" -o jsonpath='{.spec.template}' 2>/dev/null || true)"
  if [[ -z $live ]]; then
    skip "${sts}: not deployed yet, so nothing to roll"
    return 0
  fi
  planned="$(kube apply -k "$(hostpath "$OVERLAY_DIR")" --server-side --dry-run=server \
    --force-conflicts --field-manager=jeiger-data -l "$selector" \
    -o 'jsonpath={range .items[?(@.kind=="StatefulSet")]}{.spec.template}{end}')" ||
    die "${sts}: the server-side dry-run failed; nothing was applied."
  [[ -n $planned ]] || die "${sts}: the overlay renders no StatefulSet for ${selector}; nothing was applied."
  if [[ $planned == "$live" ]]; then
    skip "${sts}: pod template unchanged"
    return 0
  fi
  replicas="$(kube -n "$DATA_NS" get statefulset "$sts" -o jsonpath='{.spec.replicas}')"
  partition="$(kube -n "$DATA_NS" get statefulset "$sts" -o jsonpath='{.spec.updateStrategy.rollingUpdate.partition}')"
  if (( ${partition:-0} >= ${replicas:-1} )); then
    skip "${sts}: pod template changes; held at partition ${partition} of ${replicas}, release it one ordinal at a time (RUNBOOK)"
    return 0
  fi
  if [[ ${ALLOW_UNHELD_ROLL-0} == 1 ]]; then
    warn "${sts}: pod template changes and the roll is NOT held (partition ${partition:-0} of ${replicas}); --allow-unheld-roll"
    return 0
  fi
  hold="$(printf '{"spec":{"updateStrategy":{"rollingUpdate":{"partition":%s}}}}' "$replicas")"
  die "${sts}: this apply changes its pod template, and the roll is not held (partition ${partition:-0} of ${replicas}).
  Nothing has been applied. Hold it first, then release it one ordinal at a time (RUNBOOK.md, Rolling a change):

    kubectl -n ${DATA_NS} patch statefulset ${sts} --type merge -p '${hold}'

  On jeiger-1 that is \`sudo k3s kubectl\`. To roll it unheld on purpose: --allow-unheld-roll"
}
