#!/usr/bin/env bash
# `helm lint` + a rendered-output snapshot test for both environments.
#
#   ./verify.sh                 # lint, render, diff against snapshots/
#   ./verify.sh --update        # rewrite the snapshots after an intended change
#   ./verify.sh --dry-run       # additionally `helm install --dry-run` against
#                               # the cluster $KUBECONFIG points at
#
# ## Why a snapshot and not only a lint
#
# `helm lint` checks that the chart renders and that the YAML parses. It says
# nothing about WHAT was rendered — so removing `jeiger.com/data-client` from
# every pod, dropping a PodDisruptionBudget, or changing a probe path all lint
# perfectly. The snapshot is the diff a reviewer actually reads: a one-line
# values change that alters four hundred lines of output is visible before it
# reaches a cluster rather than after.
#
# The tag is pinned to a fixed placeholder rather than a real release, because
# the tag appears in every image reference and in two labels — a snapshot taken
# with today's version would differ from tomorrow's for no interesting reason.
#
# ## What this does NOT do
#
# It does not validate against a Kubernetes API server. `--dry-run` does, and
# that is the P38 acceptance criterion — but it needs a cluster, so it is opt-in
# and CI runs the offline half.

set -euo pipefail

CHART_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
readonly CHART_DIR
readonly SNAPSHOT_DIR="${CHART_DIR}/snapshots"

# A fixed, obviously-not-real tag. See the note above.
readonly SNAPSHOT_TAG='v0.0.0-snapshot'
readonly RELEASE='jeiger'

UPDATE=0
DRY_RUN=0
for arg in "$@"; do
  case "$arg" in
    --update) UPDATE=1 ;;
    --dry-run) DRY_RUN=1 ;;
    *)
      printf 'unknown argument: %s\n' "$arg" >&2
      exit 2
      ;;
  esac
done

command -v helm >/dev/null 2>&1 || {
  printf 'error: helm is not on PATH.\n' >&2
  exit 1
}

# Git Bash on Windows rewrites path-shaped arguments before they reach a native
# binary; `cygpath --mixed` is what `infra/k8s/bootstrap/lib/common.sh` uses for
# the same reason and this keeps the two consistent.
hostpath() {
  if command -v cygpath >/dev/null 2>&1; then cygpath --mixed "$1"; else printf '%s' "$1"; fi
}

FAILED=0

for env in staging prod; do
  values="$(hostpath "${CHART_DIR}/values-${env}.yaml")"
  chart="$(hostpath "$CHART_DIR")"
  snapshot="${SNAPSHOT_DIR}/${env}.yaml"

  printf '==> helm lint (%s)\n' "$env"
  helm lint "$chart" --values "$values" --set "global.tag=${SNAPSHOT_TAG}"

  printf '==> helm template (%s)\n' "$env"
  rendered="$(mktemp)"
  # --namespace matters: the chart puts `.Release.Namespace` into every
  # resource and into API_INTERNAL_URL, so rendering into `default` would
  # produce a snapshot that is not what a deploy produces.
  helm template "$RELEASE" "$chart" \
    --namespace "$env" \
    --values "$values" \
    --set "global.tag=${SNAPSHOT_TAG}" >"$rendered"

  if ((UPDATE)); then
    mkdir -p "$SNAPSHOT_DIR"
    cp "$rendered" "$snapshot"
    printf '    snapshot updated: %s\n' "$snapshot"
  elif [[ ! -f $snapshot ]]; then
    printf '    FAIL: %s does not exist. Run ./verify.sh --update.\n' "$snapshot" >&2
    FAILED=1
  elif diff -u "$snapshot" "$rendered" >/dev/null; then
    printf '    snapshot matches (%s lines)\n' "$(wc -l <"$snapshot" | tr -d ' ')"
  else
    printf '    FAIL: rendered output differs from %s\n' "$snapshot" >&2
    diff -u "$snapshot" "$rendered" || true
    FAILED=1
  fi
  rm -f "$rendered"

  if ((DRY_RUN)); then
    printf '==> helm install --dry-run (%s) against %s\n' \
      "$env" "$(kubectl config current-context 2>/dev/null || printf '?')"
    # `--dry-run=server` is what actually validates: the client form never
    # contacts the API server, so it would not notice a missing CRD, a rejected
    # securityContext or a ResourceQuota that refuses the release.
    helm install "$RELEASE" "$chart" \
      --namespace "$env" \
      --values "$values" \
      --set "global.tag=${SNAPSHOT_TAG}" \
      --dry-run=server >/dev/null
    printf '    rendered and accepted by the API server\n'
  fi
done

if ((FAILED)); then
  printf '\nSnapshots differ. If the change was intended: ./verify.sh --update\n' >&2
  exit 1
fi

printf '\nOK\n'
