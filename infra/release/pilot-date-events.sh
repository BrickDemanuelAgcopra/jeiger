#!/usr/bin/env bash
# PDD §19 step 3 — "Enable Date Events and RPS for verified users in pilot
# cities; legal sign-off on virtual goods before coins go live."
#
#   infra/release/pilot-date-events.sh --environment staging
#   infra/release/pilot-date-events.sh --environment staging --show
#   infra/release/pilot-date-events.sh --environment staging --off
#
# P75 · TASK-075. `flag-rollout.sh` is step 1 as a command and `pilot-region.sh`
# step 2; this is step 3, and like both it exists because the write is the easy
# half. Every row below can be written from the admin console; what the console
# cannot show is what the rows mean for a person, so the script asks `can()`.
#
# ## What the sentence becomes, and where each half is written
#
# **"Date Events and RPS"** are two flags that have existed since P08 and gate
# exactly the two capabilities: `date_events` → `event.create.date`,
# `rps_challenge` → `rps.challenge` (`FLAG_KEY_DEFINITIONS.gates`). Unlike step
# 2's Meetups, these really are OFF everywhere until now — so this *is* an
# enable, and a narrow one.
#
# **"in pilot cities"** is those two flags' targeting:
# `{countries: [CA], cities: [Toronto, Ottawa, Hamilton]}`. AND across
# dimensions, OR within one, and a dimension the request cannot answer does
# not match — so a caller with no `cf-ipcity` is outside the pilot. The cities
# are the three `GeoStagingSeedContributor` seeds, for the reason PRD §12 q212
# gave for the country: no document names a launch market, and the fixture is
# the only place any city is written down (q451). A flag, not a
# `geo_feature_rules` row, because the flag is what is off everywhere else:
# an allow-list row on a key whose flag is off would enable nothing.
#
# **"for verified users"** is `photo_verification_required`, targeted at the
# pilot country. P70 built it as a precondition of Date Mode *and* as a fourth
# mode hook (`VerificationModeHook`) that refuses every `DATE_MODE_GATED_KEYS`
# key — `event.create.date` and `rps.challenge` among them — at `can()` step 3
# for somebody without `photo_verified`, including a dater who was already in
# Date Mode when the region opted in. `photo_verification` goes on in the same
# country, or nobody there could become verified at all. "Verified" is read as
# the photo badge because that is the badge the rule asks for; an ID-only
# requirement would be a different rule (q452).
#
# **The Date Event schemes** — RPS Challenge among them — are narrowed to the
# pilot country (`cost_share_schemes.enabled_regions`), the step-2 reasoning:
# a catalogue offered everywhere beside a capability that is not drifts the
# first time somebody edits one of them.
#
# **"legal sign-off on virtual goods before coins go live"** is not a write.
# `virtual_goods` must still be `disabled`; this script fails if it is not.
# The checklist is `docs/legal/VIRTUAL-GOODS-SIGNOFF.md`, unsigned.
#
# ## What it verifies
#
# `GET /me/can?keys=event.create.date&keys=rps.challenge`, which runs the same six
# steps the guard runs, as two seeded daters (`STAGING_DATER_KEYS`, both in
# Date Mode):
#
#   · verified, in Toronto          → allowed
#   · UNverified, in Toronto        → refused at `mode`
#   · verified, in CA outside the cities → refused at `flag`
#   · verified, in the US           → refused at `flag`
#   · verified, no edge headers     → refused at `flag`
#
# The primary dater is verified the way an operator does it by hand —
# `POST /admin/users/:id/badges`, audited, with a reason — which is the path
# P70 kept for a badge "an administrator granted with no attempt behind it".
# The seed never writes a badge (`ProfileStagingSeedContributor`).
#
# ## Credentials
#
#   SMOKE_ADMIN_EMAIL / SMOKE_ADMIN_PASSWORD     writes the flags, schemes and badge
#   PILOT_DATER_EMAIL / PILOT_DATER_PASSWORD     dater-primary (verified by this script)
#   PILOT_DATER2_EMAIL / PILOT_DATER2_PASSWORD   dater-secondary (never verified)
#
# The daters' passwords come from `seed-staging.ts --print-credentials` like
# every other staging account's.

source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

ENVIRONMENT=''
NAMESPACE=''
API_URL=''
COUNTRY='CA'
CITIES='Toronto,Ottawa,Hamilton'
SHOW_ONLY=0
OFF=0
# One city in the pilot country that is not a pilot city, and one country that
# is not the pilot country, for the two "outside" probes.
readonly OUTSIDE_CITY='Montreal'
readonly OUTSIDE_COUNTRY='US'
readonly OUTSIDE_COUNTRY_CITY='New York'
readonly KEYS='event.create.date,rps.challenge'
# `/me/can` takes the key list as repeated `keys=` parameters, as the web's
# client sends it; `keys=a,b` is one unknown key and every decision reads absent.
readonly KEYS_QUERY='keys=event.create.date&keys=rps.challenge'
readonly PILOT_FLAGS=(date_events rps_challenge)
readonly VERIFICATION_FLAGS=(photo_verification photo_verification_required)
readonly PILOT_EVENT_TYPE='date'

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
    --cities)
      CITIES="${2-}"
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
    --api-url)
      API_URL="${2-}"
      shift 2
      ;;
    *) die "unknown argument: $1" ;;
  esac
done

require_environment "$ENVIRONMENT"
[[ $COUNTRY =~ ^[A-Z]{2}$ ]] ||
  die "--country must be an ISO-3166-1 alpha-2 code in capitals; got '${COUNTRY}'"
[[ $COUNTRY != "$OUTSIDE_COUNTRY" ]] ||
  die "--country ${OUTSIDE_COUNTRY} collides with the out-of-pilot probe"
[[ -n $CITIES ]] || die '--cities must name at least one city'
[[ ",${CITIES}," != *",${OUTSIDE_CITY},"* ]] ||
  die "--cities includes ${OUTSIDE_CITY}, the out-of-pilot city probe"
FIRST_CITY="${CITIES%%,*}"
if [[ -n $API_URL ]]; then
  require_api_url "$API_URL" "$ENVIRONMENT"
  require_cmd curl jq
else
  require_cmd kubectl curl jq
fi

NAMESPACE="${NAMESPACE:-$ENVIRONMENT}"
readonly ENVIRONMENT NAMESPACE COUNTRY CITIES FIRST_CITY SHOW_ONLY OFF API_URL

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

log "api-core in ${NAMESPACE}${API_URL:+ via ${API_URL}}"
open_api "$NAMESPACE" "$API_URL"
readonly API

json_string() { printf '%s' "$1" | jq -Rs .; }

# `login <email> <password>` — echoes `<accessToken> <userId>`, or dies.
login() {
  local email="$1" password="$2" body
  body="$(curl -sS --max-time 25 -X POST "${API}/auth/login" \
    -H 'Content-Type: application/json' \
    -d "{\"email\":$(json_string "$email"),\"password\":$(json_string "$password")}")" ||
    die "POST /auth/login for ${email} did not complete"
  if printf '%s' "$body" | jq -e 'has("mfa") or has("challengeId")' >/dev/null; then
    die "${email} answered an MFA challenge rather than a session"
  fi
  # Both fields must be strings: `jq -e` over a string interpolation succeeds on
  # nulls, so a 401's body used to print "signed in" with the token `null`.
  printf '%s' "$body" | jq -er 'if (.tokens.accessToken | type) == "string" and (.user.id | type) == "string" then "\(.tokens.accessToken) \(.user.id)" else empty end' ||
    die "could not sign in as ${email}: $(printf '%s' "$body" | head -c 200)"
}

[[ -n ${SMOKE_ADMIN_EMAIL-} && -n ${SMOKE_ADMIN_PASSWORD-} ]] ||
  die 'SMOKE_ADMIN_EMAIL and SMOKE_ADMIN_PASSWORD are required.'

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

CITIES_JSON="$(jq -nc --arg c "$CITIES" '$c | split(",") | map(select(length > 0))')"
PLACE_TARGETING="$(jq -nc --arg country "$COUNTRY" --argjson cities "$CITIES_JSON" \
  '{countries: [$country], cities: $cities}')"
COUNTRY_TARGETING="$(jq -nc --arg country "$COUNTRY" '{countries: [$country]}')"
readonly CITIES_JSON PLACE_TARGETING COUNTRY_TARGETING

# ---------------------------------------------------------------------------
# The write
# ---------------------------------------------------------------------------

set_flag() {
  local key="$1" state="$2" targeting="$3"
  admin PUT "/admin/flags/${key}" \
    "$(jq -nc --arg state "$state" --argjson targeting "$targeting" \
      '{state: $state, rolloutPct: 0, targeting: $targeting}')" >/dev/null
  pass "PUT /admin/flags/${key} state=${state} targeting=${targeting}"
}

if ((SHOW_ONLY == 0)); then
  if ((OFF)); then
    for flag in "${PILOT_FLAGS[@]}" "${VERIFICATION_FLAGS[@]}"; do set_flag "$flag" disabled '{}'; done
    REGIONS='[]'
  else
    for flag in "${PILOT_FLAGS[@]}"; do set_flag "$flag" enabled "$PLACE_TARGETING"; done
    for flag in "${VERIFICATION_FLAGS[@]}"; do set_flag "$flag" enabled "$COUNTRY_TARGETING"; done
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

# `expect_flag <key> <state> <targeting json>` — compares what the API stored.
expect_flag() {
  local key="$1" want_state="$2" want_targeting="$3" got
  got="$(admin GET "/admin/flags/${key}")"
  if [[ "$(jq -r '.state' <<<"$got")" == "$want_state" ]] &&
    jq -e --argjson want "$want_targeting" '.targeting == $want' <<<"$got" >/dev/null; then
    pass "${key} reads back ${want_state} $(jq -c '.targeting' <<<"$got")"
  else
    fail "${key} reads back $(jq -c '{state, targeting}' <<<"$got"), expected ${want_state} ${want_targeting}"
  fi
}

if ((OFF)); then
  for flag in "${PILOT_FLAGS[@]}" "${VERIFICATION_FLAGS[@]}"; do expect_flag "$flag" disabled '{}'; done
else
  for flag in "${PILOT_FLAGS[@]}"; do expect_flag "$flag" enabled "$PLACE_TARGETING"; done
  for flag in "${VERIFICATION_FLAGS[@]}"; do expect_flag "$flag" enabled "$COUNTRY_TARGETING"; done
fi

admin GET '/admin/cost-share/schemes' |
  jq -r --arg type "$PILOT_EVENT_TYPE" \
    '.items[] | select(.eventType == $type) |
     "      \(.eventType)/\(.code) enabled=\(.enabled) regions=\(.enabledRegions | if length == 0 then "everywhere" else join(",") end)"'

# Coins stay off until the legal sign-off (PDD §19 step 3's second half).
VG_STATE="$(admin GET '/admin/flags/virtual_goods' | jq -r '.state')"
[[ $VG_STATE == 'disabled' ]] &&
  pass 'virtual_goods is disabled — coins wait for docs/legal/VIRTUAL-GOODS-SIGNOFF.md' ||
  fail "virtual_goods is '${VG_STATE}': coins may not go live before the legal sign-off"

# ---------------------------------------------------------------------------
# …and what `can()` says for a real person, inside and outside the pilot
# ---------------------------------------------------------------------------

HEADERS_JSON="$(admin GET '/admin/config/geo.ip_headers')"
COUNTRY_HEADER="$(jq -r '(.rows[0].value.country // .default.country)' <<<"$HEADERS_JSON")"
CITY_HEADER="$(jq -r '(.rows[0].value.city // .default.city)' <<<"$HEADERS_JSON")"
[[ -n $COUNTRY_HEADER && $COUNTRY_HEADER != 'null' && -n $CITY_HEADER && $CITY_HEADER != 'null' ]] ||
  die 'geo.ip_headers names no country or no city header, so no request can be inside a pilot city'
detail "edge headers: ${COUNTRY_HEADER}, ${CITY_HEADER}"

if [[ -n ${PILOT_DATER_EMAIL-} && -n ${PILOT_DATER_PASSWORD-} ]]; then
  SESSION="$(login "$PILOT_DATER_EMAIL" "$PILOT_DATER_PASSWORD")" || exit 1
  read -r DATER_TOKEN DATER_ID <<<"$SESSION"

  if ((SHOW_ONLY == 0 && OFF == 0)); then
    admin POST "/admin/users/${DATER_ID}/badges" "$(jq -nc \
      '{badgeKey: "photo_verified",
        reason: "PDD section 19 step 3 pilot probe: the verified staging dater (pilot-date-events.sh)"}')" \
      >/dev/null
    pass "photo_verified granted to ${PILOT_DATER_EMAIL} through the audited admin route"
  fi

  # `decide <label> <token> <country|-> <city|-> <want allowed> <want reason|->`
  decide() {
    local label="$1" token="$2" country="$3" city="$4" want_allowed="$5" want_reason="$6"
    local -a header=()
    [[ $country != '-' ]] && header+=(-H "${COUNTRY_HEADER}: ${country}")
    [[ $city != '-' ]] && header+=(-H "${CITY_HEADER}: ${city}")
    curl -sS --max-time 25 -o "${TMP}/can" -H "Authorization: Bearer ${token}" \
      "${header[@]}" "${API}/me/can?${KEYS_QUERY}" ||
      {
        fail "GET /me/can (${label}) did not complete"
        return
      }
    local key allowed reason
    for key in ${KEYS//,/ }; do
      # Not `// "absent"`: jq's alternative fires on `false` too (pilot-region.sh).
      allowed="$(jq -r --arg key "$key" \
        'if .decisions[$key] == null then "absent" else (.decisions[$key].allowed | tostring) end' \
        "${TMP}/can")"
      reason="$(jq -r --arg key "$key" '.decisions[$key].reason // "-"' "${TMP}/can")"
      if [[ $allowed == "$want_allowed" ]] && [[ $want_reason == '-' || $reason == "$want_reason" ]]; then
        pass "${label}: can(${key}) = ${allowed}$([[ $reason == '-' ]] || printf ' (%s)' "$reason")"
      else
        fail "${label}: can(${key}) = ${allowed} reason=${reason}, expected ${want_allowed} reason=${want_reason}"
      fi
    done
  }

  if ((OFF)); then
    decide "verified, in ${FIRST_CITY}" "$DATER_TOKEN" "$COUNTRY" "$FIRST_CITY" 'false' 'flag'
  else
    decide "verified, in ${FIRST_CITY}" "$DATER_TOKEN" "$COUNTRY" "$FIRST_CITY" 'true' '-'
    if [[ -n ${PILOT_DATER2_EMAIL-} && -n ${PILOT_DATER2_PASSWORD-} ]]; then
      SESSION="$(login "$PILOT_DATER2_EMAIL" "$PILOT_DATER2_PASSWORD")" || exit 1
      read -r DATER2_TOKEN _ <<<"$SESSION"
      decide "UNverified, in ${FIRST_CITY}" "$DATER2_TOKEN" "$COUNTRY" "$FIRST_CITY" 'false' 'mode'
    else
      warn 'PILOT_DATER2_* unset: nothing showed the pilot refusing an unverified dater.'
    fi
    decide "verified, in ${COUNTRY} outside the cities (${OUTSIDE_CITY})" \
      "$DATER_TOKEN" "$COUNTRY" "$OUTSIDE_CITY" 'false' 'flag'
    decide "verified, in ${OUTSIDE_COUNTRY}" \
      "$DATER_TOKEN" "$OUTSIDE_COUNTRY" "$OUTSIDE_COUNTRY_CITY" 'false' 'flag'
    decide 'verified, no edge headers' "$DATER_TOKEN" '-' '-' 'false' 'flag'
  fi
else
  warn 'PILOT_DATER_EMAIL / PILOT_DATER_PASSWORD unset: the rows were written and read back,
but nothing asked the pipeline what they mean for a person. That is the half of
this script that is evidence.'
fi

printf '\n%d passed, %d failed\n' "$PASSED" "$FAILED"
if ((FAILED)); then
  printf '\n%sdate-events pilot check failed:%s\n' "$C_RED" "$C_OFF" >&2
  printf '  · %s\n' "${FAILURES[@]}" >&2
  exit 1
fi
if ((OFF)); then
  log "Date Events and RPS are off everywhere again in ${NAMESPACE}"
else
  log "Date Events and RPS are piloting in ${CITIES} (${COUNTRY}) for verified daters (${NAMESPACE})"
fi
