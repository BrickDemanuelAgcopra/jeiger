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
