#!/usr/bin/env bash
# Shared helpers for infra/release. Sourced, never executed.
#
# Deliberately NOT `infra/k8s/bootstrap/lib/common.sh`, which it otherwise
# duplicates: that file sources `versions.env`, a VPS inventory of pinned
# installer checksums that has nothing to do with a release and that a release
# should not be able to fail on. These scripts run on a GitHub runner and on a
# developer's machine, and their only prerequisites are `helm`, `kubectl`,
# `curl` and `jq`.

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
CHART_DIR="${REPO_ROOT}/infra/helm/jeiger"
readonly REPO_ROOT CHART_DIR

if [[ -t 1 ]]; then
  readonly C_DIM=$'\033[2m' C_RED=$'\033[31m' C_GREEN=$'\033[32m' C_YELLOW=$'\033[33m' C_OFF=$'\033[0m'
else
  readonly C_DIM='' C_RED='' C_GREEN='' C_YELLOW='' C_OFF=''
fi

log() { printf '%s==>%s %s\n' "$C_GREEN" "$C_OFF" "$*"; }
detail() { printf '%s    %s%s\n' "$C_DIM" "$*" "$C_OFF"; }
warn() { printf '%swarn:%s %s\n' "$C_YELLOW" "$C_OFF" "$*" >&2; }
die() {
  printf '%serror:%s %s\n' "$C_RED" "$C_OFF" "$*" >&2
  exit 1
}

# jq, with carriage returns removed.
#
# Identity on Linux. On Windows the common `jq` builds write CRLF, so
# `name="$(jq -r .name …)"` captures `api-core\r` — a value that prints exactly
# like `api-core`, compares equal to nothing, and turns every downstream match
# into a silent miss. It cost an hour the first time.
#
# `pipefail` is set above, so `jq -e` still fails the pipeline when its filter
# is false: the wrapper does not swallow an exit status.
jq() { command jq "$@" | tr -d '\r'; }

require_cmd() {
  local cmd
  for cmd in "$@"; do
    command -v "$cmd" >/dev/null 2>&1 || die "\`$cmd\` is not on PATH."
  done
}

# hostpath <path> — the same path in the form the *native* tools accept.
#
# Identity on Linux. On a developer's Windows machine these scripts run under
# Git Bash while `kubectl` and `helm` are Windows binaries, so a `/c/dev/...`
# path reaches them unresolvable and every command reports an unreachable
# cluster instead of a bad path.
hostpath() {
  if command -v cygpath >/dev/null 2>&1; then cygpath --mixed "$1"; else printf '%s' "$1"; fi
}

# require_environment <name> — `staging` or `prod`, and nothing else.
#
# The same closed list `jeiger.env` enforces in the chart. A release is the
# worst possible place to discover that a typo created a third environment.
require_environment() {
  case "${1-}" in
    staging | prod) ;;
    *) die "environment must be \`staging\` or \`prod\`, got '${1-}'." ;;
  esac
}

# values_file <environment>
values_file() { printf '%s/values-%s.yaml' "$CHART_DIR" "$1"; }

# ---------------------------------------------------------------------------
# Release tags
# ---------------------------------------------------------------------------

# A release tag is `v` plus a strict semantic version. The prerelease part is
# what decides whether production is even offered — see docs/RELEASE.md.
readonly RELEASE_TAG_PATTERN='^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z.-]+)?$'

require_release_tag() {
  [[ ${1-} =~ $RELEASE_TAG_PATTERN ]] ||
    die "'${1-}' is not a release tag. Expected vMAJOR.MINOR.PATCH, optionally with a
prerelease suffix — v0.1.0, v0.1.0-rc.1. See docs/RELEASE.md."
}

# is_prerelease <tag> — true for v0.1.0-rc.1, false for v0.1.0.
is_prerelease() {
  [[ ${1-} == *-* ]]
}

# image_tag <image> <release tag> <environment>
#
# The one place the `-<env>` suffix is decided, and it is read from
# `infra/docker/images.json` rather than from a list here: an image marked
# `perEnvironment` bakes a `NEXT_PUBLIC_*` value into its client bundle at build
# time, so its tag has to say which environment it was built for.
# `apps/api/test/infra/dockerfiles.test.ts` derives that flag from the
# Dockerfile in both directions, and `jeiger.image` in the chart appends the
# same suffix — the two halves cannot drift without a test failing.
image_tag() {
  local image="$1" tag="$2" env="$3" per_env
  per_env="$(jq -r --arg n "$image" '.[] | select(.name == $n) | .perEnvironment' \
    "${REPO_ROOT}/infra/docker/images.json")"
  case "$per_env" in
    true) printf '%s-%s' "$tag" "$env" ;;
    false) printf '%s' "$tag" ;;
    *) die "infra/docker/images.json has no entry for '${image}'." ;;
  esac
}

# require_api_url <url> <environment> — the `--api-url` mode of the scripts that
# talk to `api-core` (pilot-date-events.sh, phase-flags.sh, flag-rollout.sh;
# prod operator ruling R5, 2026-10-17).
#
# These scripts need `node` and the built `@jeiger/contracts` (flag-rollout's
# `isInRollout`), and no cluster node has Node. So they run from a workstation,
# and `api-core` is reached through a port-forward that brick opens on jeiger-1
# (`--address 127.0.0.1`) and an `ssh -L` tunnel bound to 127.0.0.1. The URL
# must therefore be a loopback address: anything else would be a script sending
# an admin's password to whatever host a typo named. Production is refused in
# this mode until it has an admin path of its own (R2's bootstrap command, R3's
# TOTP smoke step).
require_api_url() {
  local url="${1-}" environment="${2-}"
  [[ $url =~ ^http://127\.0\.0\.1:[1-9][0-9]{1,4}$ ]] ||
    die "--api-url must be http://127.0.0.1:<port>, the local end of an ssh -L tunnel; got '${url}'"
  [[ $environment != prod ]] ||
    die '--api-url refuses --environment prod until prod has an admin path (R2 bootstrap, R3 TOTP smoke).'
}

# open_api <namespace> <api-url or ''> — sets API to `<base>/api/v1`.
#
# With an --api-url (already checked by require_api_url), nothing is forwarded.
# Without one, `kubectl port-forward svc/api-core` on a free local port, the way
# smoke.sh reaches the cluster, with its pid in FORWARD_PID for the caller's
# cleanup trap. The forward's output goes to "${TMP}/pf.log", so TMP must exist.
open_api() {
  local namespace="$1" url="$2" port=''
  if [[ -n $url ]]; then
    # shellcheck disable=SC2034 # API is read by the script that sourced this file.
    API="${url}/api/v1"
    return 0
  fi
  # The log exists before the forward starts: the background job's own redirect
  # can land after the first read below, and a sed on a missing file ends the
  # script under `set -e` before it can say why (TASK-169).
  : >"${TMP}/pf.log"
  kubectl port-forward -n "$namespace" svc/api-core '0:3001' >"${TMP}/pf.log" 2>&1 &
  FORWARD_PID=$!
  for _ in $(seq 1 60); do
    port="$(sed -n 's/^Forwarding from 127\.0\.0\.1:\([0-9]*\).*/\1/p;/^Forwarding from/q' "${TMP}/pf.log")"
    [[ -n $port ]] && break
    kill -0 "$FORWARD_PID" 2>/dev/null || break
    sleep 0.25
  done
  [[ -n $port ]] || die "port-forward to api-core in ${namespace} did not open"
  # shellcheck disable=SC2034 # API is read by the script that sourced this file.
  API="http://127.0.0.1:${port}/api/v1"
}
