#!/usr/bin/env bash
# Shared helpers for infra/k8s/bootstrap. Sourced, never executed.
#
# The contract every script in this directory keeps: running it twice does the
# same thing as running it once, and a second run prints what it skipped. That
# is why each step asks about its own end state rather than assuming a fresh
# host — a bootstrap you are afraid to re-run is a bootstrap nobody re-runs,
# and then nobody knows what a node actually has on it.

set -euo pipefail

BOOTSTRAP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
readonly BOOTSTRAP_DIR

# shellcheck source=../versions.env
set -a
source "${BOOTSTRAP_DIR}/versions.env"
set +a

if [[ -t 1 ]]; then
  readonly C_DIM=$'\033[2m' C_RED=$'\033[31m' C_GREEN=$'\033[32m' C_YELLOW=$'\033[33m' C_OFF=$'\033[0m'
else
  readonly C_DIM='' C_RED='' C_GREEN='' C_YELLOW='' C_OFF=''
fi

log() { printf '%s==>%s %s\n' "$C_GREEN" "$C_OFF" "$*"; }
skip() { printf '%s -- %s%s\n' "$C_DIM" "$*" "$C_OFF"; }
warn() { printf '%swarn:%s %s\n' "$C_YELLOW" "$C_OFF" "$*" >&2; }
die() {
  printf '%serror:%s %s\n' "$C_RED" "$C_OFF" "$*" >&2
  exit 1
}

require_cmd() {
  local cmd
  for cmd in "$@"; do
    command -v "$cmd" >/dev/null 2>&1 || die "\`$cmd\` is not on PATH. See README.md — Prerequisites."
  done
}

require_root() {
  [[ ${EUID} -eq 0 ]] || die "must run as root (or under sudo): $0"
}

require_env() {
  local name
  for name in "$@"; do
    [[ -n ${!name-} ]] || die "\$$name is required. See README.md for the inventory variables."
  done
}

# hostpath <path> — the same path in the form the *native* tools accept.
#
# Identity on a VPS. On a developer's Windows machine the scripts run under Git
# Bash but `kubectl`, `helm` and `docker` are Windows binaries, so a `/c/dev/...`
# path reaches them unresolvable. Without this, `KUBECONFIG` silently points at
# nothing and every command reports an unreachable cluster.
#
# ## Do NOT reach for `MSYS2_ARG_CONV_EXCL='*'` instead
#
# It is the usual advice for the opposite problem — Git Bash mangling an argument
# that is not a path, such as `docker run -w /mnt` or a `jsonpath=` expression — and
# exporting it looks like a tidy blanket fix. It is not: it switches path conversion
# off for **every** argument of **every** command, so `jq -f /c/dev/.../images.json`
# stops resolving and fails with "No such file or directory" on a file that is
# plainly there. That is exactly how a healthy release got rolled back during P40's
# verification: `smoke.sh` could not read `infra/docker/images.json`, reported the
# image unknown, and `deploy.sh` correctly rolled back a release that was fine.
#
# So scope it to the single command that needs it — `MSYS2_ARG_CONV_EXCL='*' docker
# run …` — and use this helper everywhere else.
hostpath() {
  if command -v cygpath >/dev/null 2>&1; then
    cygpath --mixed "$1"
  else
    printf '%s' "$1"
  fi
}

# Linux package architecture, in the spelling Helm and kubeseal publish.
arch() {
  case "$(uname -m)" in
    x86_64 | amd64) printf 'amd64' ;;
    aarch64 | arm64) printf 'arm64' ;;
    *) die "unsupported architecture: $(uname -m). Add its checksum to versions.env first." ;;
  esac
}

# verify_sha256 <file> <expected>
#
# A bootstrap that curls a shell script into root's shell is the single most
# dangerous thing in this repository, so the download is separated from the
# execution and nothing runs unverified. A mismatch is fatal and says what to
# do about it, because the safe failure is to install nothing.
verify_sha256() {
  local file="$1" expected="$2" actual
  actual="$(sha256sum "$file" | cut -d' ' -f1)"
  if [[ $actual != "$expected" ]]; then
    die "checksum mismatch for $(basename "$file")
  expected ${expected}
  actual   ${actual}
Either versions.env is stale or the download was tampered with. Do NOT
\"fix\" this by pasting the actual value: re-fetch the artefact, confirm the
upstream release notes, then update versions.env in its own commit."
  fi
  skip "checksum ok: $(basename "$file")"
}

# fetch_verified <url> <sha256> <dest>
fetch_verified() {
  local url="$1" expected="$2" dest="$3"
  curl --fail --silent --show-error --location --max-time 120 --output "$dest" "$url" ||
    die "download failed: $url"
  verify_sha256 "$dest" "$expected"
}

# retry <attempts> <delay-seconds> -- <command...>
retry() {
  local attempts="$1" delay="$2" n=1
  shift 2
  [[ ${1-} == '--' ]] && shift
  until "$@"; do
    if ((n >= attempts)); then
      return 1
    fi
    n=$((n + 1))
    sleep "$delay"
  done
}

# On a k3s server node with no KUBECONFIG, export the node's own, so the tools
# these scripts call directly (kubeseal, helm, kubectl in seal.sh) find the same
# cluster `kube` does. kubeseal does not fall back to k3s.yaml by itself, and the
# first production bootstrap failed seal.sh and 06's round trip on exactly that
# (TASK-096b). A caller's KUBECONFIG still wins.
if [[ -z ${KUBECONFIG-} && -r /etc/rancher/k3s/k3s.yaml ]]; then
  export KUBECONFIG=/etc/rancher/k3s/k3s.yaml
fi

# kube <kubectl args...> — kubectl against the cluster this host bootstrapped.
#
# k3s writes a root-owned kubeconfig; KUBECONFIG set by the caller wins so the
# same scripts drive the local verification cluster.
kube() {
  if [[ -n ${KUBECONFIG-} ]]; then
    kubectl "$@"
  elif [[ -r /etc/rancher/k3s/k3s.yaml ]]; then
    KUBECONFIG=/etc/rancher/k3s/k3s.yaml kubectl "$@"
  else
    die "no kubeconfig: set \$KUBECONFIG, or run this on a k3s server node."
  fi
}

# apply_manifest <file> — server-side apply, which is what makes re-running
# safe. `kubectl apply` with client-side merge silently drops fields another
# controller owns; SSA with a stable field manager makes the second run a no-op
# and a conflict an error instead of a surprise.
apply_manifest() {
  local file
  file="$(hostpath "$1")"
  kube apply --server-side --force-conflicts --field-manager=jeiger-bootstrap -f "$file"
}

# wait_rollout <namespace> <kind/name> [timeout]
wait_rollout() {
  local ns="$1" target="$2" timeout="${3-300s}"
  kube -n "$ns" rollout status "$target" --timeout="$timeout"
}

# helm_install <release> <chart> <version> <namespace> [extra helm args...]
#
# `upgrade --install` is the idempotent form; --rollback-on-failure means a
# failed install leaves no half-applied release for the next run to trip over.
# (Helm 4 renamed this from --atomic, which still works but warns.)
#
# Two knobs, defaults unchanged for every caller (TASK-108t):
#   HELM_TIMEOUT=10m             how long Helm waits for the release
#   HELM_ROLLBACK_ON_FAILURE=1   0 = wait (`--wait=watcher`) but never roll back
# A rollback of a StatefulSet release is a second rolling restart. For a
# clustered store already degraded by the failed roll, that doubles the
# disruption instead of ending it, so such a caller fails loudly and leaves the
# decision to an operator. In Helm 4.3 `--wait` defaults to `hookOnly` unless
# --rollback-on-failure is set, so the no-rollback form must name `watcher`, or
# Helm reports success before a pod is Ready.
helm_install() {
  local release="$1" chart="$2" version="$3" namespace="$4"
  shift 4
  local -a kubeconfig_args=() failure_args=(--rollback-on-failure)
  if [[ -z ${KUBECONFIG-} && -r /etc/rancher/k3s/k3s.yaml ]]; then
    kubeconfig_args=(--kubeconfig /etc/rancher/k3s/k3s.yaml)
  fi
  [[ ${HELM_ROLLBACK_ON_FAILURE-1} == 0 ]] && failure_args=(--wait=watcher)
  helm upgrade --install "$release" "$chart" \
    "${kubeconfig_args[@]}" \
    --version "$version" \
    --namespace "$namespace" \
    --create-namespace \
    "${failure_args[@]}" \
    --timeout "${HELM_TIMEOUT-10m}" \
    "$@"
}

# confirm_destructive <what> — anything that can lock an operator out of a
# host, or delete data, asks first unless BOOTSTRAP_ASSUME_YES=1.
confirm_destructive() {
  local what="$1" reply
  if [[ ${BOOTSTRAP_ASSUME_YES-} == '1' ]]; then
    warn "BOOTSTRAP_ASSUME_YES=1 — proceeding without confirmation: ${what}"
    return 0
  fi
  printf '%s\nType "yes" to continue: ' "$what"
  read -r reply
  [[ $reply == 'yes' ]] || die 'aborted.'
}
