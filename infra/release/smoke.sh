#!/usr/bin/env bash
# The release gate: is the thing that was just deployed actually working?
#
#   infra/release/smoke.sh --environment staging --tag v0.1.0-rc.1
#   infra/release/smoke.sh --environment prod --tag v0.1.0 --ingress
#   infra/release/smoke.sh --environment staging --tag v0.1.0-rc.2 --fail-deliberately
#   infra/release/smoke.sh --environment prod --tag v0.1.0 --ingress --tls-wait 300
#
# Called by `deploy.sh` after every `helm upgrade`, and by a human when they
# want to know whether an environment is healthy right now.
#
# ## What it checks, and why those things
#
#   1. **The rollout, at the expected tag.** Before any HTTP: every Deployment
#      the chart owns is fully rolled out AND its containers run the image tag
#      this release is supposed to have. A smoke suite that passes against the
#      pods of the PREVIOUS release is worse than no smoke suite, and that is
#      the ordinary outcome of a `helm upgrade` that touched one deployable and
#      silently skipped another.
#   2. **Health.** `/health/live` says the process is up; `/health/ready` is the
#      one that matters, because `apps/api` deliberately boots with a store
#      unreachable (CLAUDE.md: "boot never depends on a store being reachable")
#      and readiness is the only thing that notices.
#   3. **Login, feed, flags, admin.** One request through each layer a deploy
#      can break on its own: `POST /auth/login` needs PostgreSQL, the blind
#      index and the mounted PII key; `GET /me/can` runs the whole PDD §6
#      pipeline; `GET /feed/masonry` needs flags and the guard; `GET
#      /admin/flags` needs RBAC and a real internal role. Together they are the
#      shortest path that touches every store.
#   4. **Each web surface answers its own health route**, which is what proves
#      the three Next.js standalone servers started rather than crash-looping.
#
# ## Two things it deliberately does NOT do
#
# **It does not skip anything quietly.** Missing credentials are a failure, not
# a skip, unless `SMOKE_ALLOW_ANONYMOUS=true` is set on purpose — a gate that
# downgrades itself when a secret is forgotten is a gate that reports green for
# a year and then does not catch the release it was written for.
#
# **It reaches the cluster through `kubectl port-forward`, not DNS.** The public
# hostnames need a resolver, a certificate and an ingress path that exist only
# once P41 finishes; the application is the same application either way. Add
# `--ingress` to check the edge as well, which is the form a real staging run
# uses.
#
# **A first install waits for its certificates, for a bounded time.** The
# Certificates cert-manager issues for a new Ingress (DNS-01) can arrive after
# the pods are Ready: prod's first install (v0.6.0, deploy run 38925381600)
# failed one check, jeiger.com "unrecognized name", because web-consumer-tls was
# issued about a minute after smoke ran. `deploy.sh` passes `--tls-wait 300` on
# a first install, and the edge check then retries a host that did not answer
# every `SMOKE_TLS_RETRY_SECONDS` (15) until the bound, logging each attempt.
# It polls the hosts rather than the Certificates because the deploy identity
# may not read `cert-manager.io` (40-ci-access-namespace.yaml.tmpl). Only a host
# that sent nothing is retried: a status, any status, is the answer. The bound
# covers the waiting, so the last attempt may end up to its own 20 s later.
#
# ## Credentials
#
#   SMOKE_USER_EMAIL / SMOKE_USER_PASSWORD     an ordinary consumer account
#   SMOKE_ADMIN_EMAIL / SMOKE_ADMIN_PASSWORD   an account holding an internal role
#   SMOKE_ADMIN_TOTP_SECRET                    its authenticator secret (base32), when the
#                                              admin login answers a second-factor challenge
#   SMOKE_ALLOW_ANONYMOUS=true                 run the negative variants instead
#
# The negative variants are not nothing: an unknown e-mail address reaching
# `POST /auth/login` still resolves the blind index against PostgreSQL and still
# spends an Argon2 hash, so a 401 proves that path end to end. What it cannot
# prove is that a real session comes back.

source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

ENVIRONMENT=''
TAG=''
NAMESPACE=''
CHECK_INGRESS=0
TLS_WAIT=0
FAIL_DELIBERATELY=0

while (($#)); do
  case "$1" in
    --environment)
      ENVIRONMENT="${2-}"
      shift 2
      ;;
    --tag)
      TAG="${2-}"
      shift 2
      ;;
    --namespace)
      NAMESPACE="${2-}"
      shift 2
      ;;
    --ingress)
      CHECK_INGRESS=1
      shift
      ;;
    --no-ingress)
      CHECK_INGRESS=0
      shift
      ;;
    --tls-wait)
      TLS_WAIT="${2-}"
      [[ $TLS_WAIT =~ ^[0-9]+$ ]] || die "--tls-wait takes a number of seconds, not '${TLS_WAIT}'"
      shift 2
      ;;
    # The switch that proves the rollback path in `deploy.sh` is real. It fails
    # one check and leaves every other one running, so the transcript shows a
    # rollback triggered by a failing gate rather than by a broken script.
    --fail-deliberately)
      FAIL_DELIBERATELY=1
      shift
      ;;
    *) die "unknown argument: $1" ;;
  esac
done

require_environment "$ENVIRONMENT"
require_release_tag "$TAG"
require_cmd kubectl curl jq
NAMESPACE="${NAMESPACE:-$ENVIRONMENT}"
TLS_RETRY_SECONDS="${SMOKE_TLS_RETRY_SECONDS:-15}"
[[ $TLS_RETRY_SECONDS =~ ^[1-9][0-9]*$ ]] || die "SMOKE_TLS_RETRY_SECONDS must be a positive number"
readonly ENVIRONMENT TAG NAMESPACE CHECK_INGRESS TLS_WAIT TLS_RETRY_SECONDS FAIL_DELIBERATELY

# `LAST_OK` rather than a return code, because a failing check must not end the
# run: `set -e` would exit on the first `return 1` and the summary — the part
# anybody reads — would never print. Every check records itself and the script
# decides at the end.
PASSED=0
FAILED=0
LAST_OK=1
declare -a FAILURES=()

pass() {
  PASSED=$((PASSED + 1))
  LAST_OK=1
  printf '  %sPASS%s  %s\n' "$C_GREEN" "$C_OFF" "$1"
}

fail() {
  FAILED=$((FAILED + 1))
  LAST_OK=0
  FAILURES+=("$1")
  printf '  %sFAIL%s  %s\n' "$C_RED" "$C_OFF" "$1"
}

TMP="$(mktemp -d)"
declare -a FORWARD_PIDS=()
cleanup() {
  local pid
  if ((${#FORWARD_PIDS[@]})); then
    for pid in "${FORWARD_PIDS[@]}"; do kill "$pid" 2>/dev/null || true; done
  fi
  rm -rf "$TMP"
}
trap cleanup EXIT

# ---------------------------------------------------------------------------
# 1. The rollout, at the expected tag
# ---------------------------------------------------------------------------

log "rollout in ${NAMESPACE} at ${TAG}"

# rollout_verdict <desired> <ready> <updated> <available> <replicas> <hpa min, or empty>
# prints `ok`, `ok-hpa` or `fail <why>`.
#
# `ok` is a finished rollout: every count, and `.status.replicas` (pods of any
# template), equal to `.spec.replicas`. `ok-hpa` is the one other healthy state
# (TASK-126): an autoscaler raised `.spec.replicas` while the smoke ran, so the
# newest pod is still starting. It needs every pod on the release template
# (`updated == replicas == desired`, so no old pod is left) and at least the
# HPA's `minReplicas` ready and available. v0.7.2's first staging smoke (deploy
# run 39461871552, attempt 2) failed a healthy release on exactly this: KEDA
# scaled notification-worker 2 -> 3 on start-up CPU and the third pod was still
# pulling its image ("desired 3, updated 3, ready 2"), so deploy.sh rolled back.
rollout_verdict() {
  local desired="$1" ready="$2" updated="$3" available="$4" replicas="$5" hpa_min="$6"
  if ((desired == 0)); then
    printf 'fail is scaled to zero replicas'
  elif ((ready == desired && updated == desired && available == desired && replicas == desired)); then
    printf 'ok'
  elif [[ -n $hpa_min ]] && ((hpa_min > 0 && updated == desired && replicas == desired &&
    ready >= hpa_min && available >= hpa_min)); then
    printf 'ok-hpa'
  else
    printf 'fail is not fully rolled out (desired %s, updated %s, ready %s, available %s, pods %s%s)' \
      "$desired" "$updated" "$ready" "$available" "$replicas" "${hpa_min:+, HPA min ${hpa_min}}"
  fi
}

# The Deployments, re-read until every one is fully rolled out or the wait runs
# out (SMOKE_ROLLOUT_WAIT seconds, 120 by default): a pod an autoscaler added a
# moment ago is not a failed release. Bounded, so a rollout that is genuinely
# stuck still fails the smoke, and `rollout_verdict` then decides.
read_deployments() {
  kubectl get deploy -n "$NAMESPACE" -l app.kubernetes.io/part-of=jeiger -o json 2>/dev/null || printf ''
}
all_rolled_out() {
  printf '%s' "$1" | jq -e '
    .items | length > 0 and all(.[];
      (.spec.replicas // 0) > 0
      and (.status.readyReplicas // 0) == (.spec.replicas // 0)
      and (.status.updatedReplicas // 0) == (.spec.replicas // 0)
      and (.status.availableReplicas // 0) == (.spec.replicas // 0)
      and (.status.replicas // 0) == (.spec.replicas // 0))' >/dev/null
}
rollout_deadline=$((SECONDS + ${SMOKE_ROLLOUT_WAIT:-120}))
deployments="$(read_deployments)"
while [[ -n $deployments ]] && ! all_rolled_out "$deployments" && ((SECONDS < rollout_deadline)); do
  sleep 5
  deployments="$(read_deployments)"
done

# Each Deployment's HPA floor, keyed by the Deployment it scales (a KEDA
# ScaledObject owns an HPA named keda-hpa-<name>). Unreadable means none: the
# strict rule then applies.
hpa_mins="$(kubectl get hpa -n "$NAMESPACE" -o json 2>/dev/null | jq -c '
  [.items[] | select(.spec.scaleTargetRef.kind == "Deployment")
   | {key: .spec.scaleTargetRef.name, value: (.spec.minReplicas // 1)}] | from_entries' 2>/dev/null || true)"
[[ -n $hpa_mins ]] || hpa_mins='{}'

[[ -n $deployments ]] ||
  die "no Deployments labelled app.kubernetes.io/part-of=jeiger in namespace ${NAMESPACE}.
Is the release installed, and is KUBECONFIG pointing at the right cluster?"

mapfile -t names < <(printf '%s' "$deployments" | jq -r '.items[].metadata.name' | sort)
((${#names[@]})) || die "the chart's label selector matched no Deployment in ${NAMESPACE}."

has_deployable() { printf '%s\n' "${names[@]}" | grep -qx "$1"; }

# image_problem <deployment> <comma-separated images> — prints why the images
# are wrong for this release, or nothing when they are right.
#
# A deployable (an entry in infra/docker/images.json) runs this release's tag in
# every container. Anything else the chart labels part-of=jeiger is somebody
# else's image that no release builds — media-origin's nginx (TASK-117e) — so
# it cannot carry the tag; it must be pinned by digest instead, which keeps a
# floating tag a failure. v0.7.0-rc.1 died here: image_tag has no entry for it.
image_problem() {
  local name="$1" images="$2" expected image
  if jq -e --arg n "$name" 'any(.[]; .name == $n)' "${REPO_ROOT}/infra/docker/images.json" >/dev/null; then
    expected="$(image_tag "$name" "$TAG" "$ENVIRONMENT")"
    for image in ${images//,/ }; do
      [[ ${image##*:} == "$expected" ]] || { printf '%s' "runs ${images} — expected the tag ${expected}"; return 0; }
    done
  else
    for image in ${images//,/ }; do
      [[ $image == *@sha256:* ]] || { printf '%s' "runs ${images} — not a deployable, so it must be pinned by digest"; return 0; }
    done
  fi
}

for name in "${names[@]}"; do
  read -r desired ready updated available replicas images <<<"$(
    printf '%s' "$deployments" | jq -r --arg n "$name" '
      .items[] | select(.metadata.name == $n)
      | [ (.spec.replicas // 0),
          (.status.readyReplicas // 0),
          (.status.updatedReplicas // 0),
          (.status.availableReplicas // 0),
          (.status.replicas // 0),
          ([.spec.template.spec.containers[].image] | join(",")) ]
      | @tsv'
  )"

  # Every container of every pod template, not just the first: a sidecar added
  # later would otherwise be exempt from the version check.
  problem="$(image_problem "$name" "$images")"
  at="${images##*:}"
  [[ $images == *@sha256:* ]] && at="${images%%@*}"
  at="${at##*/}"

  hpa_min="$(printf '%s' "$hpa_mins" | jq -r --arg n "$name" '.[$n] // empty')"
  verdict="$(rollout_verdict "$desired" "$ready" "$updated" "$available" "$replicas" "$hpa_min")"

  if [[ -n $problem ]]; then
    fail "${name} ${problem}"
  elif [[ $verdict == ok ]]; then
    pass "${name} ${desired}/${desired} at ${at}"
  elif [[ $verdict == ok-hpa ]]; then
    pass "${name} ${ready}/${desired} ready at ${at}: an autoscaler scaled it up mid-rollout; every pod is on this release (HPA min ${hpa_min})"
  else
    fail "${name} ${verdict#fail }"
  fi
done

# ---------------------------------------------------------------------------
# 2. Port-forwards and HTTP helpers
# ---------------------------------------------------------------------------

# forward <service> <remote port> — sets FORWARD_PORT, returns non-zero on
# failure.
#
# It sets a global rather than echoing, because a command substitution runs the
# function in a SUBSHELL: the background `kubectl` would survive the subshell
# while the pid recorded for the cleanup trap would not, and every run would
# leak a port-forward.
#
# Local port 0 lets kubectl pick a free one. Asking for a fixed port is how a
# smoke run fails on a developer's machine because something else holds 3001,
# and that failure looks exactly like a broken deployment.
FORWARD_PORT=''
forward() {
  local service="$1" port="$2" out="${TMP}/pf-${1}.log" pid
  FORWARD_PORT=''
  # The log exists before the forward starts: the background job's own redirect
  # can land after the first read below, and a sed on a missing file would end
  # the run under `set -e` — failing the smoke, and so rolling back (TASK-169).
  : >"$out"
  kubectl port-forward -n "$NAMESPACE" "svc/${service}" "0:${port}" >"$out" 2>&1 &
  pid=$!
  FORWARD_PIDS+=("$pid")
  for _ in $(seq 1 60); do
    # `q` on the first match rather than `| head -1`: `pipefail` is on, and a
    # `head` that closes the pipe early makes `sed` fail, which would make this
    # assignment fail, which under `set -e` would end the run.
    FORWARD_PORT="$(sed -n 's/^Forwarding from 127\.0\.0\.1:\([0-9]*\).*/\1/p;/^Forwarding from/q' "$out")"
    [[ -n $FORWARD_PORT ]] && return 0
    kill -0 "$pid" 2>/dev/null || break
    sleep 0.25
  done
  return 1
}

service_exists() { kubectl get svc -n "$NAMESPACE" "$1" >/dev/null 2>&1; }

# http <method> <url> [curl args…] — echoes the status code; body in $TMP/body.
# `000` means the connection never completed, which is a distinct failure from
# any status the server chose to send.
http() {
  local method="$1" url="$2"
  shift 2
  http_code --max-time 25 -o "${TMP}/body" -X "$method" "$url" "$@"
}

# http_code [curl args…] — the status the server sent, or exactly `000` when
# none came back; curl's message is left in $TMP/curl.err.
#
# Two failures shaped this. A failed curl has already printed `000` through
# `-w`, and the old fallback that printed `000` again made it `000000`, which
# the TLS check read as an answer: five hosts that refused the handshake
# passed (v0.6.0-rc.4). And a curl can fail AFTER the status arrived — a body
# still streaming at `--max-time` — when `-w` prints the real code and curl
# exits 28; discarding that would fail a healthy release on a slow page. So
# curl's exit status is ignored, and only what it printed decides.
http_code() {
  local code
  code="$(curl -sS -w '%{http_code}' "$@" 2>"${TMP}/curl.err")" || true
  [[ $code =~ ^[1-5][0-9]{2}$ ]] || code='000'
  printf '%s' "$code"
}

# expect <label> <expected status> <actual status>. Records the result and sets
# LAST_OK; never returns non-zero — see the note above.
expect() {
  local label="$1" expected="$2" actual="$3" excerpt=''
  if [[ $actual == "$expected" ]]; then
    pass "${label} → ${actual}"
    return 0
  fi
  [[ -s ${TMP}/body ]] && excerpt=" · $(head -c 200 "${TMP}/body" | tr -d '\n')"
  fail "${label} → ${actual}, expected ${expected}${excerpt}"
  return 0
}

# totp_code — the current authenticator code for SMOKE_ADMIN_TOTP_SECRET.
#
# An internal role must have a second factor in production
# (`security.mfa_required_for_internal_roles` stays true; prod operator R3,
# PRD §12 q211), so the admin login answers a challenge, and smoke completes it
# with the code an authenticator app would show. RFC 6238 with the server's own
# parameters (`TOTP_PARAMETERS`, identity.constants.ts: SHA1, 6 digits, 30 s;
# the secret is otpauth's base32), in python3's standard library, which every
# runner and node already has. The secret is read from the ENVIRONMENT inside
# python, never put on a command line (any account can read /proc/*/cmdline)
# and never printed. SMOKE_TOTP_AT pins the time, for the unit test only.
totp_code() {
  python3 -I -c '
import base64, hashlib, hmac, os, struct, time
secret = "".join(os.environ["SMOKE_ADMIN_TOTP_SECRET"].split()).upper()
key = base64.b32decode(secret + "=" * (-len(secret) % 8))
at = int(os.environ.get("SMOKE_TOTP_AT") or time.time())
mac = hmac.new(key, struct.pack(">Q", at // 30), hashlib.sha1).digest()
offset = mac[-1] & 15
print("%06d" % ((struct.unpack(">I", mac[offset:offset + 4])[0] & 0x7FFFFFFF) % 1000000))
'
}

# mfa_verify <mfaToken> — answers the challenge with the current code; echoes
# the status, the session in $TMP/body (`POST /auth/mfa/verify`, mfa.controller.ts).
mfa_verify() {
  local code
  code="$(totp_code)" || return 1
  http POST "${api}/auth/mfa/verify" -H 'content-type: application/json' \
    -d "$(jq -nc --arg t "$1" --arg c "$code" '{mfaToken: $t, method: "totp", code: $c}')"
}

# admin_mfa — completes an admin login that answered `{mfaRequired: true, …}`
# (in $TMP/body). Records the result; never returns non-zero (see `expect`).
#
# `TotpService` accepts a code once per 30-second step and burns that step, so
# a smoke run that starts in the same step as the previous one (the rollback
# gate right after a failed one) is refused with 401. It then waits for the
# next step and answers once more; the challenge allows five attempts.
admin_mfa() {
  local token status
  token="$(jq -r '.mfaToken // empty' "${TMP}/body")"
  if [[ -z ${SMOKE_ADMIN_TOTP_SECRET-} ]]; then
    fail '  the admin login answered a second-factor challenge and SMOKE_ADMIN_TOTP_SECRET is unset (PRD §12 q211)'
    return 0
  fi
  if [[ -z $token ]]; then
    fail '  the admin login challenge carried no mfaToken'
    return 0
  fi
  status="$(mfa_verify "$token")" || status='000'
  if [[ $status == '401' ]]; then
    detail 'the code was refused; waiting for the next 30-second step (a step is accepted once)'
    sleep "${SMOKE_TOTP_WAIT:-$((31 - $(date +%s) % 30))}"
    status="$(mfa_verify "$token")" || status='000'
  fi
  expect 'POST /auth/mfa/verify (admin, totp)' 200 "$status"
}

# ---------------------------------------------------------------------------
# 3. api-core
# ---------------------------------------------------------------------------

api=''
if has_deployable 'api-core' && service_exists api-core; then
  log 'api-core'
  if forward api-core 3001; then
    api="http://127.0.0.1:${FORWARD_PORT}/api/v1"
  else
    fail 'api-core: port-forward did not open'
  fi
fi

if [[ -n $api ]]; then
  expect 'GET /health/live' 200 "$(http GET "${api}/health/live")"

  expect 'GET /health/ready' 200 "$(http GET "${api}/health/ready")"
  if ((LAST_OK)); then
    # Terminus answers 200 only when every indicator is up, but the payload is
    # what says WHICH store was checked — a readiness probe that silently lost
    # an indicator would still be green.
    stores="$(jq -r '.details | keys | join(", ")' "${TMP}/body" 2>/dev/null || printf '')"
    if [[ -n $stores ]]; then
      pass "  readiness covers: ${stores}"
    else
      fail '  /health/ready answered 200 with no indicator details'
    fi
  fi

  # `masonry_home_v2` is off until PDD §19 step 1 rolls it out, so a refusal is
  # the correct answer in a fresh environment — but only a refusal that came
  # from the `can()` pipeline. A 403 whose envelope carries `details.reason`
  # proves flags, entitlements and the guard all ran; a 500 or a 404 does not.
  feed_status="$(http GET "${api}/feed/masonry?limit=4")"
  case "$feed_status" in
    200)
      pass "GET /feed/masonry → 200 ($(jq -r '(.items // []) | length' "${TMP}/body" 2>/dev/null || printf '?') items)"
      ;;
    403)
      reason="$(jq -r '.details.reason // empty' "${TMP}/body" 2>/dev/null || printf '')"
      if [[ -n $reason ]]; then
        pass "GET /feed/masonry → 403 refused by can(), reason '${reason}'"
      else
        fail 'GET /feed/masonry → 403 with no details.reason — that is not a can() refusal'
      fi
      ;;
    *) fail "GET /feed/masonry → ${feed_status}, expected 200 or a can() 403" ;;
  esac

  expect 'GET /flags/evaluate' 200 "$(http GET "${api}/flags/evaluate")"
  if ((LAST_OK)); then
    # FLAG-1: the public evaluator returns `{flags: {key: boolean}}` and never
    # the rule that produced it — targeting names plan, group and cohort
    # identifiers and describes unreleased features. Asserted on the shape
    # rather than by grepping for the word, and asserted here as well as in the
    # unit tests because this is the deployed artefact rather than the source.
    if jq -e '(.flags | type == "object") and (.flags | to_entries | all(.value | type == "boolean")) and ((keys - ["flags"]) | length == 0)' \
      "${TMP}/body" >/dev/null 2>&1; then
      pass "  /flags/evaluate returned $(jq -r '.flags | length' "${TMP}/body") resolved booleans and nothing else"
    else
      fail "  /flags/evaluate answered something other than booleans: $(head -c 200 "${TMP}/body" | tr -d '\n')"
    fi
  fi

  if [[ ${SMOKE_ALLOW_ANONYMOUS-} == 'true' ]]; then
    warn 'SMOKE_ALLOW_ANONYMOUS=true — running the negative variants; no real session is proven'
    body='{"email":"smoke-no-such-account@jeiger.invalid","password":"not-the-password-1A!"}'
    expect 'POST /auth/login (unknown account)' 401 \
      "$(http POST "${api}/auth/login" -H 'content-type: application/json' -d "$body")"
    expect 'GET /me/can (anonymous)' 401 "$(http GET "${api}/me/can?keys=event.create.date")"
    expect 'GET /admin/flags (anonymous)' 401 "$(http GET "${api}/admin/flags")"
  else
    [[ -n ${SMOKE_USER_EMAIL-} && -n ${SMOKE_USER_PASSWORD-} ]] ||
      die 'SMOKE_USER_EMAIL and SMOKE_USER_PASSWORD are required. Set
SMOKE_ALLOW_ANONYMOUS=true to run the negative variants instead, deliberately.'
    [[ -n ${SMOKE_ADMIN_EMAIL-} && -n ${SMOKE_ADMIN_PASSWORD-} ]] ||
      die 'SMOKE_ADMIN_EMAIL and SMOKE_ADMIN_PASSWORD are required (see above).'

    login() {
      http POST "${api}/auth/login" -H 'content-type: application/json' \
        -d "$(jq -nc --arg e "$1" --arg p "$2" '{email: $e, password: $p}')"
    }

    expect 'POST /auth/login' 200 "$(login "$SMOKE_USER_EMAIL" "$SMOKE_USER_PASSWORD")"
    if ((LAST_OK)); then
      user_token="$(jq -r '.tokens.accessToken // empty' "${TMP}/body")"
      if [[ -n $user_token ]]; then
        pass '  the response carried an access token'
        expect 'GET /me/can (authenticated)' 200 \
          "$(http GET "${api}/me/can?keys=event.create.date" -H "authorization: Bearer ${user_token}")"
      else
        # A 200 answering with an MFA challenge instead of a session is not a
        # failure of the platform — it is the wrong account for a smoke test.
        fail '  no tokens in the login response (an MFA challenge? use an account without a second factor)'
      fi
    fi

    expect 'POST /auth/login (admin)' 200 "$(login "$SMOKE_ADMIN_EMAIL" "$SMOKE_ADMIN_PASSWORD")"
    if ((LAST_OK)) && jq -e '.mfaRequired == true' "${TMP}/body" >/dev/null 2>&1; then
      admin_mfa
    fi
    if ((LAST_OK)); then
      admin_token="$(jq -r '.tokens.accessToken // empty' "${TMP}/body")"
      if [[ -n $admin_token ]]; then
        expect 'GET /admin/flags' 200 \
          "$(http GET "${api}/admin/flags" -H "authorization: Bearer ${admin_token}")"
      else
        fail '  no tokens in the admin login response'
      fi
    fi
  fi
fi

# ---------------------------------------------------------------------------
# 4. The web surfaces
# ---------------------------------------------------------------------------

# The two `.well-known` documents that associate this origin with the mobile
# apps (PDD §12 universal links; P41 · TASK-041a).
#
# ## Why a release checks these, when neither is on any user's critical path
#
# Because the failure is completely silent. Both routes answer `200` with an
# EMPTY document when `APPLE_APP_ID` / `ANDROID_PACKAGE_NAME` /
# `ANDROID_CERT_FINGERPRINTS` are unset — which is the correct answer when no app
# is associated, and indistinguishable from a deployment that forgot them. iOS
# and Android then decline the association with no error surfaced anywhere, every
# deep link opens the browser instead of the app, and the first report is a user
# saying "the link does not work on my phone" weeks later.
#
# So this checks the SHAPE rather than only the status: a non-empty
# `applinks.details` carrying an `appIDs` entry, and a statement carrying a
# `package_name` and at least one fingerprint.
#
# An empty document is a WARNING, not a failure. It is the legitimate state of an
# environment with no published app — which is every environment today — and
# failing a release for it would teach everybody to ignore a red line, which is
# the argument the `colyseus` exemption below makes. A 404, a 500 or a document
# that is present and malformed is a failure.
check_app_links() {
  local base="$1" status

  status="$(http GET "${base}/.well-known/apple-app-site-association")"
  if [[ $status != '200' ]]; then
    fail "GET /.well-known/apple-app-site-association -> ${status}, expected 200"
  elif grep -q '"appIDs":\["[^"]' "${TMP}/body"; then
    # `grep -o` rather than a `sed` backreference. An earlier draft of this
    # line carried a literal 0x01 byte where the backreference was meant, so
    # the identifier never printed and the PASS line read
    # "apple-app-site-association:" and nothing. It passed.
    pass "apple-app-site-association: $(grep -o '"appIDs":\["[^"]*' "${TMP}/body" | cut -d'"' -f4)"
  else
    warn "apple-app-site-association: served, but applinks.details is empty. APPLE_APP_ID is unset, so iOS will not associate this origin with any app."
  fi

  status="$(http GET "${base}/.well-known/assetlinks.json")"
  if [[ $status != '200' ]]; then
    fail "GET /.well-known/assetlinks.json -> ${status}, expected 200"
  elif grep -q '"sha256_cert_fingerprints":\["[0-9A-Fa-f:]' "${TMP}/body"; then
    pass "assetlinks.json: $(grep -o '"package_name":"[^"]*' "${TMP}/body" | cut -d'"' -f4)"
  else
    warn "assetlinks.json: served, but the statement list is empty. ANDROID_PACKAGE_NAME and ANDROID_CERT_FINGERPRINTS are unset, so Android will not associate this origin."
  fi
}

for name in "${names[@]}"; do
  case "$name" in
    web-*) ;;
    *) continue ;;
  esac
  log "$name"
  if ! service_exists "$name"; then
    fail "${name} has no Service"
    continue
  fi
  port="$(kubectl get svc -n "$NAMESPACE" "$name" -o jsonpath='{.spec.ports[0].port}' | tr -d '\r')"
  if forward "$name" "$port"; then
    base="http://127.0.0.1:${FORWARD_PORT}"
    expect "GET ${name} /api/health" 200 "$(http GET "${base}/api/health")"
    # An `if` rather than `[[ … ]] && …`: under `set -e` an AND-list whose first
    # element is false returns 1 and ends the run, so the two surfaces that are
    # not the consumer would silently abort the smoke suite.
    if [[ $name == 'web-consumer' ]]; then check_app_links "$base"; fi
  else
    fail "${name}: port-forward did not open"
  fi
done

# `colyseus` was exempt here until P75: its image was P06's placeholder, which
# listens on nothing. P59 shipped the real room server and nothing ended the
# exemption, so v0.3.0 — the first release to carry it — found it the hard way
# (a crash loop on a missing Secret key, caught only by the rollout's readiness).
# `/health/ready` is 200 only once the matchmaker has reached Redis.
if has_deployable 'colyseus'; then
  log colyseus
  if ! service_exists colyseus; then
    fail 'colyseus has no Service'
  else
    port="$(kubectl get svc -n "$NAMESPACE" colyseus -o jsonpath='{.spec.ports[0].port}' | tr -d '')"
    if forward colyseus "$port"; then
      expect 'GET colyseus /health/ready' 200 "$(http GET "http://127.0.0.1:${FORWARD_PORT}/health/ready")"
    else
      fail 'colyseus: port-forward did not open'
    fi
  fi
fi

# ---------------------------------------------------------------------------
# 5. The edge, when asked
# ---------------------------------------------------------------------------

# check_tls <host> — one host at the edge, retried while `SECONDS` leaves room
# for another wait before `TLS_DEADLINE` (see the header). Records the result.
check_tls() {
  local host="$1" status attempt=1
  while :; do
    # No `-k`. A certificate that does not verify is a failed release: every
    # browser and every mobile client would refuse it, and the whole point of
    # cert-manager is that this never needs a human.
    status="$(http_code --max-time 20 -o /dev/null "https://${host}/")"
    if [[ $status != '000' ]]; then break; fi
    ((SECONDS + TLS_RETRY_SECONDS <= TLS_DEADLINE)) || break
    printf '  wait  https://%s/ attempt %d did not answer (%s); retrying in %ds, %ds left\n' \
      "$host" "$attempt" "$(head -c 120 "${TMP}/curl.err" | tr -d '\n')" \
      "$TLS_RETRY_SECONDS" "$((TLS_DEADLINE - SECONDS))"
    sleep "$TLS_RETRY_SECONDS"
    attempt=$((attempt + 1))
  done
  if [[ $status == '000' ]]; then
    fail "https://${host}/ did not answer after ${attempt} attempt(s): $(head -c 160 "${TMP}/curl.err" | tr -d '\n')"
  else
    local after=''
    if ((attempt > 1)); then after=" (attempt ${attempt})"; fi
    pass "https://${host}/ → ${status} with a verified certificate${after}"
  fi
}

if ((CHECK_INGRESS)); then
  log 'ingress and TLS'
  # One bound for every host: the Certificates are issued in parallel.
  TLS_DEADLINE=$((SECONDS + TLS_WAIT))
  if ((TLS_WAIT)); then detail "a host that does not answer is retried for up to ${TLS_WAIT}s (first install)"; fi
  mapfile -t hosts < <(kubectl get ingress -n "$NAMESPACE" \
    -o jsonpath='{range .items[*]}{range .spec.rules[*]}{.host}{"\n"}{end}{end}' | tr -d '\r' | grep . | sort -u)
  ((${#hosts[@]})) || fail 'no Ingress hosts found'
  for host in "${hosts[@]}"; do check_tls "$host"; done
fi

# ---------------------------------------------------------------------------
# 6. The deliberate failure
# ---------------------------------------------------------------------------

if ((FAIL_DELIBERATELY)); then
  fail 'deliberate failure requested with --fail-deliberately (rollback rehearsal)'
fi

printf '\n%d passed, %d failed\n' "$PASSED" "$FAILED"
if ((FAILED)); then
  printf '\n%sSmoke failed:%s\n' "$C_RED" "$C_OFF" >&2
  printf '  · %s\n' "${FAILURES[@]}" >&2
  exit 1
fi
log "smoke passed against ${TAG} in ${NAMESPACE}"
