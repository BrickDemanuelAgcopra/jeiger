#!/usr/bin/env bash
# Run the Playwright suites against the API that is deployed in `staging`.
#
#   infra/release/local/e2e-against-staging.sh            # all three surfaces
#   infra/release/local/e2e-against-staging.sh web admin  # a subset
#
# P41b · TASK-041b.
#
# ## What "against staging" means here, and what it does not
#
# The **API** is the deployed one: a `kubectl port-forward` onto `svc/api-core`
# in the `staging` namespace, at the `v0.1.0` release, with the entitlement
# matrix, the flag states and the thirty-two accounts P41a seeded. That is the
# tier these suites actually exercise.
#
# The **web tier is served locally**, by each config's own `webServer` block,
# which builds and runs `.next/standalone` — "exactly what
# `infra/docker/web.Dockerfile` assembles and runs", as those headers say. It is
# not the pod.
#
# That is a deliberate choice rather than a shortcut. `next build` inlines every
# `NEXT_PUBLIC_*` value (PRD §12 question 196), so the deployed bundle believes
# its origin is `https://staging.jeiger.com`. A browser pointed at a
# port-forwarded pod sends `Origin: http://127.0.0.1:PORT`, `assertSameOrigin`
# refuses every mutation, and the suite fails in a way that looks like a broken
# CSRF implementation and is not. Making it work would need a second set of web
# images built for a localhost origin — two artefacts where the whole point of
# the per-environment build is that there is one per environment.
#
# ## `DATABASE_URL` must stay local, and here it can be both
#
# All three suites call `databaseIsLocal()` and **skip themselves** against a
# non-local database — CLAUDE.md, "never run e2e against non-local DBs". That
# rail is not defeated here and must not be: what makes this work is that the
# rehearsal's staging release is backed by the `infra/local` compose PostgreSQL,
# so `127.0.0.1:5432` is simultaneously local and the database the deployed API
# reads. On a real staging cluster it would not be, and these suites would skip
# — correctly.
#
# ## It writes to the environment
#
# The specs register accounts, create categories and write config rows. Against
# staging that is what staging is for, and `cleanUpAccounts` removes what it can
# — but the rows are real. Do not point this at anything you mind changing.
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../../.." && pwd)"
readonly SCRIPT_DIR REPO_ROOT
readonly NS="${JEIGER_NAMESPACE:-staging}"

cd "$REPO_ROOT" || exit 1

SURFACES=("$@")
((${#SURFACES[@]})) || SURFACES=(web business admin)

TMP="$(mktemp -d)"
FORWARD_PID=''
cleanup() {
  [[ -n $FORWARD_PID ]] && kill "$FORWARD_PID" 2>/dev/null
  rm -rf "$TMP"
}
trap cleanup EXIT

printf '==> port-forwarding api-core in %s\n' "$NS"
: >"${TMP}/pf.log" # exists before the forward writes it (TASK-169, as lib.sh's open_api)
kubectl port-forward -n "$NS" svc/api-core '0:3001' >"${TMP}/pf.log" 2>&1 &
FORWARD_PID=$!

PORT=''
for _ in $(seq 1 60); do
  PORT="$(sed -n 's/^Forwarding from 127\.0\.0\.1:\([0-9]*\).*/\1/p;/^Forwarding from/q' "${TMP}/pf.log")"
  [[ -n $PORT ]] && break
  kill -0 "$FORWARD_PID" 2>/dev/null || break
  sleep 0.25
done
[[ -n $PORT ]] || {
  printf 'port-forward to api-core in %s did not open\n' "$NS" >&2
  exit 1
}

export NEXT_PUBLIC_API_URL="http://127.0.0.1:${PORT}"
printf '    api-core at %s\n' "$NEXT_PUBLIC_API_URL"

# The suites read this directly to reach PostgreSQL for their fixtures, and
# `databaseIsLocal()` refuses anything but a loopback host. `apps/api/.env` is
# where a developer's own value lives; this only fills it in when it is unset, so
# a deliberate override is respected.
if [[ -z ${DATABASE_URL-} ]]; then
  DATABASE_URL="$(sed -n 's/^DATABASE_URL=//p' apps/api/.env | head -1)"
  export DATABASE_URL
fi
[[ -n ${DATABASE_URL-} ]] || {
  printf 'DATABASE_URL is unset and apps/api/.env does not define one. The suites\n' >&2
  printf 'would skip every spec that needs a fixture, and report that as a pass.\n' >&2
  exit 1
}

# REDIS_URL matters as much, and fails far more quietly.
#
# `bustMasonryOrder`, `bustEntitlements` and the flag and RBAC busters all
# `return` silently when it is unset — a deliberate posture, because a cache that
# cannot be busted means a spec waits out a TTL rather than failing. What that
# turns into here is a spec reading a **cached masonry ordering** for up to
# `feed.order_cache_seconds` (300 by default) while polling for sixty seconds,
# and then failing with the previous ordering in the received array and nothing
# at all to say why.
#
# That cost an hour of P41b. It is a hard failure now rather than a silent
# degradation.
if [[ -z ${REDIS_URL-} ]]; then
  REDIS_URL="$(sed -n 's/^REDIS_URL=//p' apps/api/.env | head -1)"
  export REDIS_URL
fi
[[ -n ${REDIS_URL-} ]] || {
  printf 'REDIS_URL is unset and apps/api/.env does not define one. Every cache\n' >&2
  printf 'buster in the fixtures is then a silent no-op, and specs that read a\n' >&2
  printf 'cached masonry ordering fail with no indication of the cause.\n' >&2
  exit 1
}

# A readiness check before three ten-minute suites, because `apiIsUp()` answers
# false for an unreachable API and every spec then SKIPS — a run that looks like
# a pass and asserted nothing.
ready="$(curl -sS --max-time 10 -o /dev/null -w '%{http_code}' \
  "${NEXT_PUBLIC_API_URL}/api/v1/health/ready" || printf '000')"
[[ $ready == '200' ]] || {
  printf 'api-core /health/ready -> %s. Fix that before running the suites: every\n' "$ready" >&2
  printf 'spec skips against an unreachable API and the run reports success.\n' >&2
  exit 1
}
printf '    /health/ready -> 200\n\n'

declare -a FAILED=()
for surface in "${SURFACES[@]}"; do
  printf '==> %s\n' "$surface"
  if pnpm --filter "@jeiger/${surface}" test:e2e; then
    printf '    %s: passed\n' "$surface"
  else
    printf '    %s: FAILED\n' "$surface"
    FAILED+=("$surface")
  fi
done

printf '\n'
if ((${#FAILED[@]})); then
  printf 'failed: %s\n' "${FAILED[*]}" >&2
  exit 1
fi
printf 'all %d suite(s) passed against %s in %s\n' "${#SURFACES[@]}" "$NEXT_PUBLIC_API_URL" "$NS"
