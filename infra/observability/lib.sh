#!/usr/bin/env bash
# Shared setup for infra/observability. Sourced, never executed.
#
# Thin on purpose, for the reason `infra/k8s/data/lib.sh` gives: everything
# general — log/skip/warn/die, require_cmd, retry, kube, apply_manifest,
# wait_rollout, helm_install, hostpath — already exists in
# ../k8s/bootstrap/lib/common.sh and is reused rather than copied. Two copies of
# a `kube()` wrapper eventually disagree about which kubeconfig wins, and the one
# that disagrees is the one somebody is debugging at the time.
#
# So this adds four things: the version pins, OBS_DIR, the environment argument
# that the per-environment manifests take, and `render` — the one thing neither
# sibling needed.

set -euo pipefail

OBS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
readonly OBS_DIR

# common.sh sets BOOTSTRAP_DIR relative to itself and sources
# ../bootstrap/versions.env, so the k3s, Helm and PSS pins are in scope here too.
# shellcheck source=../k8s/bootstrap/lib/common.sh
source "${OBS_DIR}/../k8s/bootstrap/lib/common.sh"

# shellcheck source=versions.env
set -a
source "${OBS_DIR}/versions.env"
set +a

# ---------------------------------------------------------------------------
# Git Bash argument mangling
# ---------------------------------------------------------------------------
# MSYS rewrites any ARGUMENT that looks like a Unix path into a Windows one. That
# is right for `kubectl apply -f /c/dev/...` — which `hostpath()` handles
# explicitly — and wrong for everything this directory does with `kubectl exec`
# and `kubectl port-forward`, where the path belongs to a Linux container or is a
# URL path:
#
#   kubectl exec … -- wget -qO- http://localhost:9090/api/v1/targets
#     -> http://localhost:9090C:/Program Files/Git/api/v1/targets
#
# Disabling it wholesale is safe because every path that has to reach a Windows
# binary goes through `hostpath`, which calls cygpath itself. On Linux both
# variables are ignored.
if [[ ${OSTYPE-} == msys* || ${OSTYPE-} == cygwin* ]]; then
  export MSYS_NO_PATHCONV=1
  export MSYS2_ARG_CONV_EXCL='*'
fi

# ---------------------------------------------------------------------------
# …and the consequence of having done that
# ---------------------------------------------------------------------------
# Disabling the rewrite above also stops MSYS converting the KUBECONFIG
# *environment variable*, so a Unix-form path — which is exactly what
# `local/k3s-up.sh` prints in its instructions — reaches a Windows `kubectl.exe`
# unreadable. kubectl then talks to no cluster and answers every `get` with "not
# found", so the first script that checks for something reports
#
#   error: namespace observability does not exist
#
# on a cluster where it plainly does. Measured, not theorised: that is how the
# first run of `01-install.sh` failed.
#
# Normalised here rather than at each call site, and then ASSERTED: a kubeconfig
# that cannot reach a cluster has to fail saying so, not by claiming the cluster is
# empty.
if [[ -n ${KUBECONFIG-} ]]; then
  KUBECONFIG="$(hostpath "$KUBECONFIG")"
  export KUBECONFIG
fi

require_reachable_cluster() {
  local context
  context="$(kube config current-context 2>/dev/null || true)"
  kube get --raw /version >/dev/null 2>&1 || die "cannot reach a Kubernetes cluster.
  KUBECONFIG=${KUBECONFIG:-<unset>}
  context=${context:-<none>}
On Windows, \$KUBECONFIG has to be a path kubectl.exe can read — this library
converts it, so a failure here means the file is missing or the cluster is down
rather than that the path is in the wrong form."
}

# ---------------------------------------------------------------------------
# Names the manifests and the dashboards agree on
# ---------------------------------------------------------------------------
# Here to be READ by the scripts, not to parameterise anything: a script that
# greps for a Grafana datasource uid should not have the string in three places.
# Changing one of these means changing a dashboard too.
#
# One statement each, with one directive: every name here is read by 02-verify.sh
# or 03-dashboards.sh, which source this file, and shellcheck analyses one file at a
# time so it cannot see that.
#
# shellcheck disable=SC2034
readonly DS_PROMETHEUS='prometheus' DS_TEMPO='tempo' DS_LOKI='loki' DS_ALERTMANAGER='alertmanager'
# The label the Grafana sidecar watches. kube-prometheus-stack's default; restated
# because `03-dashboards.sh` puts it on every ConfigMap it creates.
#
# shellcheck disable=SC2034
readonly DASHBOARD_LABEL='grafana_dashboard' DASHBOARD_LABEL_VALUE='1'
# `jeiger.com/observability: "true"` — what ties a PrometheusRule, a ServiceMonitor
# or a PodMonitor to THIS Prometheus — is deliberately NOT a variable here. It
# appears only in manifests and values files, never in a script, so a constant would
# be a comment pretending to be code. `values/kube-prometheus-stack.values.yaml` is
# where the selectors that read it live, and
# `apps/api/test/infra/observability.test.ts` asserts every rule file carries it.

# ---------------------------------------------------------------------------
# The environment argument
# ---------------------------------------------------------------------------
# Only the per-environment manifests take one — the stack itself is shared. It is
# derived into namespace names rather than passed as a namespace, for the reason
# `infra/k8s/data/lib.sh` gives: a script that accepts a namespace can be pointed
# at the wrong one.
require_env_arg() {
  local value="${1-}"
  case "$value" in
    staging | prod) ;;
    '') die "usage: $(basename "$0") <staging|prod>" ;;
    *) die "unknown environment '${value}'. Expected staging or prod." ;;
  esac

  JEIGER_ENV="$value"
  APP_NS="$value"
  DATA_NS="${value}-data"
  export JEIGER_ENV APP_NS DATA_NS
}

# ---------------------------------------------------------------------------
# render <template> [more vars...]
# ---------------------------------------------------------------------------
# Substitute `${NAME}` in a `.tmpl` and print the result.
#
# `envsubst` is deliberately NOT used: it is not installed on a plain Debian VPS
# (it is in gettext-base) and it substitutes EVERY `${...}` it sees, including
# the `${env:MY_POD_IP}` that an OpenTelemetry collector config legitimately
# contains and the `$__rate_interval` a Grafana panel does. This substitutes only
# the names it is given, so anything else survives untouched.
#
# Refusing an unset variable rather than substituting empty is the point: a
# manifest with an empty namespace applies cleanly into the wrong place.
render() {
  local template="$1"
  shift
  local -a names=("$@")
  local content name value

  content="$(cat "$template")"
  for name in "${names[@]}"; do
    value="${!name-}"
    [[ -n $value ]] || die "\$${name} is empty; ${template##*/} needs it."
    # Bash parameter substitution, so no sed quoting and no eval.
    content="${content//\$\{${name}\}/${value}}"
  done

  # Anything left that looks like one of OUR placeholders is a template that
  # names a variable the caller did not pass — silently shipping `${DATA_NS}`
  # into a live manifest is exactly the failure this function exists to prevent.
  if [[ $content =~ \$\{[A-Z][A-Z0-9_]*\} ]]; then
    die "${template##*/} still contains ${BASH_REMATCH[0]} after rendering."
  fi
  printf '%s\n' "$content"
}

# ---------------------------------------------------------------------------
# wait_for <namespace> <condition> <resource> [timeout]
# ---------------------------------------------------------------------------
# `kubectl wait` fails immediately if the object does not exist yet, which on a
# freshly applied manifest is a race rather than a failure — so this retries
# until the object appears and only then waits on the condition. Identical to
# `infra/k8s/data/lib.sh`'s; duplicated because neither directory should have to
# source the other's private library.
wait_for() {
  local ns="$1" condition="$2" resource="$3" timeout="${4-600s}"
  retry 60 5 -- kube -n "$ns" get "$resource" >/dev/null 2>&1 ||
    die "${resource} never appeared in ${ns}"
  kube -n "$ns" wait --for="$condition" "$resource" --timeout="$timeout"
}

# ---------------------------------------------------------------------------
# in_cluster_curl <url> [curl args...]
# ---------------------------------------------------------------------------
# Query an in-cluster HTTP API without a port-forward.
#
# A one-shot pod rather than `kubectl port-forward`, for two reasons. A
# port-forward is a background process that has to be reaped, and on Windows a
# killed `kubectl port-forward` regularly leaves the socket bound — so a verify
# script that opens six of them fails on its second run for reasons that have
# nothing to do with the cluster. And a pod inside the namespace proves the
# NetworkPolicies allow the path, which a forward through the API server does not.
#
# The image is the one P36's netpol probe already uses, pinned by the same digest.
readonly OBS_PROBE_IMAGE='alpine/curl:8.22.0@sha256:d7720f8cffb47e7a80d01fb2c1b38562fab0e436948537e9b77dc312d29d12d6'

in_cluster_curl() {
  local url="$1"
  shift
  kube -n "$OBS_NAMESPACE" run "obs-probe-$RANDOM" \
    --rm --attach --quiet --restart=Never \
    --image "$OBS_PROBE_IMAGE" \
    --overrides='{"spec":{"securityContext":{"runAsNonRoot":true,"runAsUser":65534,"seccompProfile":{"type":"RuntimeDefault"}},"containers":[{"name":"probe","image":"'"$OBS_PROBE_IMAGE"'","securityContext":{"allowPrivilegeEscalation":false,"capabilities":{"drop":["ALL"]},"readOnlyRootFilesystem":true},"command":["curl","--silent","--show-error","--fail","--max-time","20"'"$(printf ',"%s"' "$@" "$url")"']}]}}' \
    2>/dev/null
}

# down_targets — one line per DOWN target in a Prometheus /api/v1/targets body on
# stdin: `<scrapeUrl>  <lastError>`. Prometheus writes each target's fields in a
# fixed order (… scrapeUrl, globalUrl, lastError, lastScrape, …, health …), so
# `lastError` comes BEFORE `health`; the first version of this matched them the
# other way round and printed nothing on every run. A lastError holds escaped
# quotes (`Get \"http://…\": context deadline exceeded`), so it is matched as a
# JSON string, not as `[^"]*`. No jq: 02-verify.sh runs on a server that may not
# have it.
down_targets() {
  grep -oE '"scrapeUrl":"[^"]*"[^}]*"health":"down"' |
    sed -E 's/^"scrapeUrl":"([^"]*)".*"lastError":"(([^"\\]|\\.)*)".*$/\1  \2/; s/\\"/"/g' || true
}
