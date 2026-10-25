#!/usr/bin/env bash
# PDD §19 step 2 — "Enable Meetup Events and cost sharing for a pilot region."
#
#   infra/release/pilot-region.sh --environment staging --country CA
#   infra/release/pilot-region.sh --environment staging --show
#   infra/release/pilot-region.sh --environment staging --country CA --off
#
# P57 · TASK-057. `flag-rollout.sh` is step 1 as a command; this is step 2 as a
# command, and it exists for the same reason: the write is the easy half.
#
# ## The sentence does not say what it sounds like
#
# Three things about "enable for a pilot region" are true and none is obvious
# from the outside. All three are properties of `evaluateGeoFeatureRules`
# (`packages/contracts/src/geo.ts`), which is the engine PDD §6 step 2 runs.
#
# 1. **There is nothing to enable.** `event.create.meetup` has no flag —
#    `EVENT_TYPE_RULES` gives `standard` and `meetup` a `flagKey` of `null`,
#    because a flag seeded off would switch off the most basic thing an
#    organizer does. Meetup Events are already on, everywhere. So step 2 is not
#    an enable at all: it is a **restriction to one market**, written as one
#    `geo_feature_rules` row.
#
# 2. **One `allowed: true` row turns the key into an allow-list.** That is
#    semantic 3 of the engine, and it is what makes a pilot expressible in one
#    row instead of two hundred — but it means this script **takes the
#    capability away from every country except the pilot**. Read that sentence
#    again before running it against production.
#
# 3. **A caller whose country the request could not establish is refused.**
#    Once any rule exists for a key, an empty location path denies: "we could
#    not tell" is not a reason to serve a market restriction. `request.geo` is
#    written by `GeoContextMiddleware` from the edge headers named in
#    `geo.ip_headers`, so a deployment sitting behind no edge at all restricts
#    the capability to nobody. This script checks that case on purpose.
#
# ## Meetup Events and cost sharing are the same dial
#
# Every mutating cost-share route — `PUT …/cost-share`, `POST
# …/participants/send`, the three `…/proposals/:roundId/*` decisions — is gated
# by `COST_SHARE_SEND_GATE`, which selects `event.create.<eventType>` from the
# body. There is no `costshare.*` feature key, so cost sharing on a Meetup
# **cannot** be piloted separately from Meetup Events: restricting the one
# restricts the other. PRD §12 records it rather than inventing a key here.
#
# What the cost-share catalogue *does* have of its own is a region list per
# scheme (`cost_share_schemes.enabled_regions`, feature map §12 "RPS toggle per
# region/plan"), so the schemes are narrowed to the same country in the same
# run — otherwise a pilot region would be reading a catalogue offered
# everywhere, and the two halves would drift the first time somebody edited one.
#
# ## What it verifies, and why each check is here
#
# `PUT /admin/geo-rules` answering 200 proves the row landed and nothing else.
# So after the write this asks the live API the only question that matters —
# **what does `can()` say for a real person?** — three times, at
# `GET /me/can`, which runs the same six steps the guard runs:
#
#   · inside the pilot  → allowed
#   · outside it        → refused, reason `geo`
#   · country unknown   → refused, reason `geo`   (point 3 above)
#
# The country is supplied as the edge header `geo.ip_headers` names, read off
# the deployment rather than hard-coded here, because a deployment behind a
# different edge renames all five in one config write.
#
# It also asserts that **`virtual_goods` is still off**. Until P75 it asserted
# the two step-3 flags were; step 3 is now `pilot-date-events.sh`'s, and the
# coin economy is the one dial neither step may turn (PDD §19 step 3's legal
# sign-off).
#
# ## Credentials
#
#   SMOKE_ADMIN_EMAIL / SMOKE_ADMIN_PASSWORD   writes the rule and the schemes
#   SMOKE_USER_EMAIL / SMOKE_USER_PASSWORD     the person `can()` is resolved for
#
# The two accounts the release gate already needs (`STAGING_ACCOUNTS`).

source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

ENVIRONMENT=''
NAMESPACE=''
COUNTRY='CA'
SHOW_ONLY=0
OFF=0
# The capability PDD §19 step 2 names. A second one would be a second argument,
# not a second script — but there is only one, for the reason in the header.
readonly PILOT_KEY='event.create.meetup'
readonly PILOT_EVENT_TYPE='meetup'
readonly OUTSIDE_COUNTRY='US'

while (($#)); do
  case "$1" in
    --environment)
      ENVIRONMENT="${2-}"
      shift 2
      ;;
    --namespace)
      NAMESPACE="${2-}"
      shift 2
      ;;
    --country)
      COUNTRY="${2-}"
      shift 2
      ;;
    --show)
      SHOW_ONLY=1
      shift
      ;;
    --off)
      OFF=1
      shift
      ;;
    *) die "unknown argument: $1" ;;
  esac
done

require_environment "$ENVIRONMENT"
[[ $COUNTRY =~ ^[A-Z]{2}$ ]] ||
  die "--country must be an ISO-3166-1 alpha-2 code in capitals; got '${COUNTRY}'"
[[ $COUNTRY != "$OUTSIDE_COUNTRY" ]] ||
  die "--country ${OUTSIDE_COUNTRY} collides with the out-of-region probe; pick another or edit OUTSIDE_COUNTRY"
require_cmd kubectl curl jq

NAMESPACE="${NAMESPACE:-$ENVIRONMENT}"
readonly ENVIRONMENT NAMESPACE COUNTRY SHOW_ONLY OFF

# The same two counters and the same two words `smoke.sh` and `flag-rollout.sh`
# print. Two small copies beat one shared abstraction that fits neither caller.
PASSED=0
FAILED=0
declare -a FAILURES=()

pass() {
  PASSED=$((PASSED + 1))
  printf '  %sPASS%s  %s\n' "$C_GREEN" "$C_OFF" "$1"
}

fail() {
  FAILED=$((FAILED + 1))
  FAILURES+=("$1")
  printf '  %sFAIL%s  %s\n' "$C_RED" "$C_OFF" "$1"
}

TMP="$(mktemp -d)"
FORWARD_PID=''
cleanup() {
  [[ -n $FORWARD_PID ]] && kill "$FORWARD_PID" 2>/dev/null
  rm -rf "$TMP"
}
trap cleanup EXIT

# ---------------------------------------------------------------------------
# Reach the API the way `smoke.sh` does: a port-forward, not DNS.
# ---------------------------------------------------------------------------

log "api-core in ${NAMESPACE}"
: >"${TMP}/pf.log" # exists before the forward writes it (TASK-169, as lib.sh's open_api)
kubectl port-forward -n "$NAMESPACE" svc/api-core '0:3001' >"${TMP}/pf.log" 2>&1 &
FORWARD_PID=$!

PORT=''
for _ in $(seq 1 60); do
  PORT="$(sed -n 's/^Forwarding from 127\.0\.0\.1:\([0-9]*\).*/\1/p;/^Forwarding from/q' "${TMP}/pf.log")"
  [[ -n $PORT ]] && break
  kill -0 "$FORWARD_PID" 2>/dev/null || break
  sleep 0.25
done
[[ -n $PORT ]] || die "port-forward to api-core in ${NAMESPACE} did not open"
readonly API="http://127.0.0.1:${PORT}/api/v1"

json_string() { printf '%s' "$1" | jq -Rs .; }

# `login <email> <password>` — echoes `<accessToken> <userId>`, or dies.
login() {
  local email="$1" password="$2" body
  body="$(curl -sS --max-time 25 -X POST "${API}/auth/login" \
    -H 'Content-Type: application/json' \
    -d "{\"email\":$(json_string "$email"),\"password\":$(json_string "$password")}")" ||
    die "POST /auth/login for ${email} did not complete"

  # An account with a second factor answers a CHALLENGE and no tokens, which is
  # indistinguishable from a broken login unless somebody says so out loud
  # (PRD §12 q204).
  if printf '%s' "$body" | jq -e 'has("mfa") or has("challengeId")' >/dev/null; then
    die "${email} answered an MFA challenge rather than a session"
  fi
  printf '%s' "$body" | jq -er '"\(.tokens.accessToken) \(.user.id)"' ||
    die "could not sign in as ${email}: $(printf '%s' "$body" | head -c 200)"
}

[[ -n ${SMOKE_ADMIN_EMAIL-} && -n ${SMOKE_ADMIN_PASSWORD-} ]] ||
  die 'SMOKE_ADMIN_EMAIL and SMOKE_ADMIN_PASSWORD are required — this writes a market restriction.'

SESSION="$(login "$SMOKE_ADMIN_EMAIL" "$SMOKE_ADMIN_PASSWORD")" || exit 1
read -r ADMIN_TOKEN _ <<<"$SESSION"
pass "signed in as ${SMOKE_ADMIN_EMAIL}"

# `admin <method> <path> [body]` — echoes the body, dies on a non-2xx.
admin() {
  local method="$1" path="$2" body="${3-}" status
  if [[ -n $body ]]; then
    status="$(curl -sS --max-time 25 -o "${TMP}/out" -w '%{http_code}' -X "$method" "${API}${path}" \
      -H "Authorization: Bearer ${ADMIN_TOKEN}" -H 'Content-Type: application/json' -d "$body")"
  else
    status="$(curl -sS --max-time 25 -o "${TMP}/out" -w '%{http_code}' -X "$method" "${API}${path}" \
      -H "Authorization: Bearer ${ADMIN_TOKEN}")"
  fi
  [[ $status =~ ^2 ]] || die "${method} ${path} -> ${status}: $(head -c 300 "${TMP}/out")"
  cat "${TMP}/out"
}

# ---------------------------------------------------------------------------
# The pilot node
# ---------------------------------------------------------------------------

LOCATION_ID="$(admin GET '/admin/locations?roots=true&limit=100' |
  jq -r --arg code "$COUNTRY" '.items[] | select(.kind == "country" and .code == $code) | .id' |
  head -n 1)"

if [[ -z $LOCATION_ID ]]; then
  die "no country node with code ${COUNTRY} in ${NAMESPACE}. The hierarchy is seeded by
\`db:seed:staging\` (GeoStagingSeedContributor) or by a GeoNames import; a pilot
cannot be written against a place the platform has never heard of."
fi
pass "${COUNTRY} is location ${LOCATION_ID}"

# ---------------------------------------------------------------------------
# The write
# ---------------------------------------------------------------------------

if ((SHOW_ONLY == 0)); then
  if ((OFF)); then
    RULE_ID="$(admin GET "/admin/geo-rules?featureKey=${PILOT_KEY}" |
      jq -r --arg loc "$LOCATION_ID" '.[] | select(.locationId == $loc) | .id' | head -n 1)"
    if [[ -n $RULE_ID ]]; then
      admin DELETE "/admin/geo-rules/${RULE_ID}" >/dev/null
      pass "removed the ${COUNTRY} rule for ${PILOT_KEY}: the capability is available everywhere again"
    else
      pass "no ${COUNTRY} rule for ${PILOT_KEY} to remove"
    fi
  else
    admin PUT '/admin/geo-rules' "$(jq -nc \
      --arg key "$PILOT_KEY" --arg loc "$LOCATION_ID" --arg note "PDD section 19 step 2 pilot region" \
      '{featureKey: $key, locationId: $loc, allowed: true, note: $note}')" >/dev/null
    pass "PUT /admin/geo-rules ${PILOT_KEY} allowed at ${COUNTRY}"
  fi

  # The schemes: the same country, or everywhere again.
  if ((OFF)); then
    REGIONS='[]'
  else
    REGIONS="$(jq -nc --arg c "$COUNTRY" '[$c]')"
  fi
  SCHEME_IDS="$(admin GET '/admin/cost-share/schemes' |
    jq -r --arg type "$PILOT_EVENT_TYPE" '.items[] | select(.eventType == $type) | .id')"
  [[ -n $SCHEME_IDS ]] || die "no ${PILOT_EVENT_TYPE} schemes in the catalogue: \`db:seed\` has not run"
  while read -r scheme_id; do
    [[ -n $scheme_id ]] || continue
    admin PATCH "/admin/cost-share/schemes/${scheme_id}" \
      "$(jq -nc --argjson regions "$REGIONS" '{enabledRegions: $regions}')" >/dev/null
  done <<<"$SCHEME_IDS"
  pass "$(wc -l <<<"$SCHEME_IDS" | tr -d ' ') ${PILOT_EVENT_TYPE} schemes now offered in ${REGIONS}"
fi

# ---------------------------------------------------------------------------
# The read-back
# ---------------------------------------------------------------------------

admin GET "/admin/geo-rules?featureKey=${PILOT_KEY}" >"${TMP}/rules"
ALLOW_COUNT="$(jq '[.[] | select(.allowed)] | length' "${TMP}/rules")"
HERE="$(jq -r --arg loc "$LOCATION_ID" \
  '[.[] | select(.locationId == $loc)] | if length == 0 then "none" else (.[0].allowed | tostring) end' \
  "${TMP}/rules")"

if ((OFF)); then
  [[ $HERE == 'none' ]] &&
    pass "${PILOT_KEY} has no rule at ${COUNTRY}" ||
    fail "${PILOT_KEY} still has a rule at ${COUNTRY}: allowed=${HERE}"
else
  [[ $HERE == 'true' ]] &&
    pass "${PILOT_KEY} reads back as allowed at ${COUNTRY}" ||
    fail "${PILOT_KEY} at ${COUNTRY} reads back as '${HERE}', not an allow rule"
  # Semantic 3: the allow-list is only a pilot if the pilot is the whole of it.
  ((ALLOW_COUNT == 1)) &&
    pass "it is the only allow rule for ${PILOT_KEY}, so the allow-list is exactly the pilot" ||
    warn "${PILOT_KEY} has ${ALLOW_COUNT} allow rules: the pilot is the union of all of them,
which is more markets than --country names. \`--show\` lists them."
fi

jq -r '.[] | "      \(.featureKey) @ \(.locationId) allowed=\(.allowed) — \(.note // "no note")"' \
  "${TMP}/rules"

admin GET '/admin/cost-share/schemes' |
  jq -r --arg type "$PILOT_EVENT_TYPE" \
    '.items[] | select(.eventType == $type) |
     "      \(.eventType)/\(.code) enabled=\(.enabled) regions=\(.enabledRegions | if length == 0 then "everywhere" else join(",") end)"'

# ---------------------------------------------------------------------------
# …and what `can()` says for a real person, in and out of the pilot
# ---------------------------------------------------------------------------

# The header the edge supplies, read off the deployment: `geo.ip_headers` is a
# config row, and an operator behind a different edge renames all five at once.
COUNTRY_HEADER="$(admin GET '/admin/config/geo.ip_headers' |
  jq -r '(.rows[0].value.country // .default.country)')"
[[ -n $COUNTRY_HEADER && $COUNTRY_HEADER != 'null' ]] ||
  die 'geo.ip_headers names no country header, so no request can establish a country at all'
detail "country header: ${COUNTRY_HEADER}"

if [[ -n ${SMOKE_USER_EMAIL-} && -n ${SMOKE_USER_PASSWORD-} ]]; then
  SESSION="$(login "$SMOKE_USER_EMAIL" "$SMOKE_USER_PASSWORD")" || exit 1
  read -r USER_TOKEN _ <<<"$SESSION"

  # `decide <label> <country|-> <want allowed> <want reason|->`
  decide() {
    local label="$1" country="$2" want_allowed="$3" want_reason="$4" allowed reason
    local -a header=()
    [[ $country != '-' ]] && header=(-H "${COUNTRY_HEADER}: ${country}")
    curl -sS --max-time 25 -o "${TMP}/can" -H "Authorization: Bearer ${USER_TOKEN}" \
      "${header[@]}" "${API}/me/can?keys=${PILOT_KEY}" ||
      { fail "GET /me/can (${label}) did not complete"; return; }

    # NOT `// "absent"`: jq's alternative operator fires on `false` as
    # well as `null`, so a denial - the answer this check exists to see - would
    # read as a missing key. It cost this script its first real run.
    allowed="$(jq -r --arg key "$PILOT_KEY" \
      'if .decisions[$key] == null then "absent" else (.decisions[$key].allowed | tostring) end' \
      "${TMP}/can")"
    reason="$(jq -r --arg key "$PILOT_KEY" '.decisions[$key].reason // "-"' "${TMP}/can")"

    if [[ $allowed == "$want_allowed" ]] && [[ $want_reason == '-' || $reason == "$want_reason" ]]; then
      pass "${label}: can(${PILOT_KEY}) = ${allowed}$([[ $reason == '-' ]] || printf ' (%s)' "$reason")"
    else
      fail "${label}: can(${PILOT_KEY}) = ${allowed} reason=${reason}, expected ${want_allowed} reason=${want_reason}"
    fi
  }

  if ((OFF)); then
    decide "inside ${COUNTRY}" "$COUNTRY" 'true' '-'
    decide "outside (${OUTSIDE_COUNTRY})" "$OUTSIDE_COUNTRY" 'true' '-'
    decide 'country unknown' '-' 'true' '-'
  else
    decide "inside the pilot (${COUNTRY})" "$COUNTRY" 'true' '-'
    decide "outside the pilot (${OUTSIDE_COUNTRY})" "$OUTSIDE_COUNTRY" 'false' 'geo'
    # Point 3 in the header: an unlocatable caller is refused, which is a real
    # consequence of a pilot and not a bug. A deployment behind no edge has
    # every caller in this state.
    decide 'country unknown' '-' 'false' 'geo'
  fi
else
  warn 'SMOKE_USER_EMAIL / SMOKE_USER_PASSWORD unset: the rows were written and read back,
but nothing asked the pipeline what they mean for a person. That is the half of
this script that is evidence.'
fi

# ---------------------------------------------------------------------------
# PDD §19 step 3 is its own script, and coins stay off
# ---------------------------------------------------------------------------

# P57 asserted that `date_events` and `rps_challenge` were still off, so a
# step-2 run could not silently take step 3. P75 took step 3 with
# `pilot-date-events.sh`, which owns those two flags now; what this script can
# still check without knowing that pilot is the one thing both steps must
# leave alone: the coin economy waits for the legal sign-off.
state="$(admin GET '/admin/flags/virtual_goods' | jq -r '.state')"
[[ $state == 'disabled' ]] &&
  pass 'virtual_goods is still disabled — coins wait for docs/legal/VIRTUAL-GOODS-SIGNOFF.md' ||
  fail "virtual_goods is '${state}': PDD §19 step 3 puts coins behind a legal sign-off"

printf '\n%d passed, %d failed\n' "$PASSED" "$FAILED"
if ((FAILED)); then
  printf '\n%spilot region check failed:%s\n' "$C_RED" "$C_OFF" >&2
  printf '  · %s\n' "${FAILURES[@]}" >&2
  exit 1
fi
if ((OFF)); then
  log "${PILOT_KEY} is available everywhere again in ${NAMESPACE}"
else
  log "${PILOT_KEY} and the ${PILOT_EVENT_TYPE} cost-share catalogue are piloting in ${COUNTRY} (${NAMESPACE})"
fi
