#!/usr/bin/env bash
# Phase 4's flags, turned on progressively — one wave at a time, each flag
# 10% -> 100% -> enabled, with the smoke gate between steps.
#
#   infra/release/phase4-flags.sh --environment staging --wave a --to 10
#   infra/release/phase4-flags.sh --environment staging --wave a --to 100
#   infra/release/phase4-flags.sh --environment staging --wave a --enable
#   infra/release/phase4-flags.sh --environment staging --wave b --enable --smoke-tag v0.4.0
#   infra/release/phase4-flags.sh --environment staging --show
#   infra/release/phase4-flags.sh --environment staging --wave b --off
#
# P96 · TASK-096. The implementation plan's "Phase 4 flags enabled
# progressively". PDD §19 names no Phase-4 flag at all — its step 4 is about
# `fee_schedule` (`fee-stream.sh`) — so the waves below are an operational
# choice, recorded as PRD §12 q864 rather than presented as a requirement.
#
# ## Why a wrapper and not a new rollout
#
# `flag-rollout.sh` already does the part that is hard: it writes, reads back,
# computes the share the shipped `rolloutBucket` puts in, and asks the live API
# whether one real user's bucket agrees. This script only decides ORDER — which
# flags move together, and that a wave does not move until the gate passed —
# and it calls that script once per flag so each step keeps its own evidence.
#
# ## The waves
#
#   a  things that move no money: page upgrades, posts, portfolio, sponsors,
#      business Q&A, Talk, QR check-in, the waitlist, organizer broadcasts.
#   b  things that move money: gifts, tickets, Request a Quote, the
#      Restaurant Suite and its survey, advertising, Event Boost, the ad-free
#      upsell, support requests (their priority tier is a plan perk).
#
# A wave B flag is on only as far as Stripe is: with no key a purchase is
# recorded and closed unpaid (the P87a refusal chain), which is safe.
#
# ## Held, on purpose (q864)
#
#   · the model-backed flags — no model vendor is configured in staging and
#     every deciding threshold ships `null`, so turning them on proves only
#     that a disabled path says `available: false`;
#   · `marketing_campaigns` and `outbound_webhooks` — both send to somebody
#     outside the platform, which is a decision for a person, not a script;
#   · `virtual_goods` — the legal sign-off (docs/legal/VIRTUAL-GOODS-SIGNOFF.md).
#     This script FAILS if it finds it on, as both pilot scripts do.
#
# `test/infra/phase4-flags.test.ts` holds WAVE_A, WAVE_B, HELD and EARLIER to
# the flag catalogue: every catalogued flag is in exactly one of them, so a flag
# added later cannot be silently absent from a phase's decision.
#
# ## Re-run after every release
#
# The staging seed hook resets `gift_this` to disabled with the other two
# phase-one flags (PDD §19 step 1, q457). So `--wave b --enable` is a
# post-release step, like `pilot-date-events.sh`.
#
# ## Credentials
#
#   SMOKE_ADMIN_EMAIL / SMOKE_ADMIN_PASSWORD   writes the flags
#   SMOKE_USER_EMAIL / SMOKE_USER_PASSWORD     flag-rollout.sh's bucket probe; smoke

source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

readonly WAVE_A=(
  page_upgrades business_posts portfolio sponsors business_qa
  talk_forum qr_checkin event_waitlist organizer_broadcasts
)
readonly WAVE_B=(
  gift_this event_ticketing services restaurant guest_survey
  ads event_boost ads_free_upsell support_requests
)
readonly HELD=(
  ai_business_qa ai_event_planner ai_gift_suggestions ai_business_digest
  ai_lead_summaries rps_trash_talk media_ai_moderation trust_detectors
  marketing_campaigns outbound_webhooks virtual_goods
)
# Decided by an earlier phase's step or pilot, or owned by a later phase's task.
# Listed so the catalogue test can tell "decided elsewhere" from "forgotten".
readonly EARLIER=(
  date_events rps_challenge masonry_home_v2 ai_assistant menu_vision
  friends_enabled hybrid_events network_events event_templates community_events
  elite_events event_reviews member_dues opening_moves ai_photo_feedback
  travel_mode liked_you discover suggest_a_date share_date photo_verification
  id_verification photo_verification_required chat_gifs voice_notes
  question_game review_before_send snooze_mode bee_pilot calls fundraising
  instant_match profile_recommendations ai_receptionist pro_networks
  registration_form_builder broadcast_segments enterprise_organizations
  enterprise_lead_routing enterprise_data_feeds enterprise_ads ads_offline_attribution
  ads_audiences ads_creative_engine certified_partners affiliates data_licensing
  ads_syndication email_ads white_label sdk_licensing
)

ENVIRONMENT=''
NAMESPACE=''
WAVE=''
TO=''
ENABLE=0
OFF=0
SHOW_ONLY=0
SMOKE_TAG=''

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
    --wave)
      WAVE="${2-}"
      shift 2
      ;;
    --to)
      TO="${2-}"
      shift 2
      ;;
    --enable)
      ENABLE=1
      shift
      ;;
    --off)
      OFF=1
      shift
      ;;
    --show)
      SHOW_ONLY=1
      shift
      ;;
    --smoke-tag)
      SMOKE_TAG="${2-}"
      shift 2
      ;;
    *) die "unknown argument: $1" ;;
  esac
done

require_environment "$ENVIRONMENT"
require_cmd kubectl curl jq node
NAMESPACE="${NAMESPACE:-$ENVIRONMENT}"
[[ -z $SMOKE_TAG ]] || require_release_tag "$SMOKE_TAG"

if ((SHOW_ONLY == 0)); then
  case "$WAVE" in
    a) FLAGS=("${WAVE_A[@]}") ;;
    b) FLAGS=("${WAVE_B[@]}") ;;
    *) die "--wave must be a or b; got '${WAVE}'" ;;
  esac
  (((ENABLE + OFF + (${#TO} > 0 ? 1 : 0)) == 1)) ||
    die 'name exactly one of --to <pct>, --enable, --off'
  [[ -z $TO || $TO =~ ^(0|[1-9][0-9]?|100)$ ]] || die "--to must be 0-100; got '${TO}'"
fi
readonly ENVIRONMENT NAMESPACE WAVE TO ENABLE OFF SHOW_ONLY SMOKE_TAG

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

HERE="$(dirname "${BASH_SOURCE[0]}")"

# ---------------------------------------------------------------------------
# A session of our own: the states before a step, --off, and the read-back
# ---------------------------------------------------------------------------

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

[[ -n ${SMOKE_ADMIN_EMAIL-} && -n ${SMOKE_ADMIN_PASSWORD-} ]] ||
  die 'SMOKE_ADMIN_EMAIL and SMOKE_ADMIN_PASSWORD are required.'
ADMIN_TOKEN="$(curl -sS --max-time 25 -X POST "${API}/auth/login" \
  -H 'Content-Type: application/json' \
  -d "$(jq -nc --arg e "$SMOKE_ADMIN_EMAIL" --arg p "$SMOKE_ADMIN_PASSWORD" \
    '{email: $e, password: $p}')" | jq -er '.tokens.accessToken')" ||
  die "could not sign in as ${SMOKE_ADMIN_EMAIL}"

# `flag_state <key>` — "<state> <rolloutPct>", or "missing".
flag_state() {
  local status
  status="$(curl -sS --max-time 25 -o "${TMP}/flag" -w '%{http_code}' \
    -H "Authorization: Bearer ${ADMIN_TOKEN}" "${API}/admin/flags/$1")"
  if [[ $status == '200' ]]; then
    jq -r '"\(.state) \(.rolloutPct)"' "${TMP}/flag"
  else
    printf 'missing'
  fi
}

# ---------------------------------------------------------------------------
# The steps — one flag-rollout.sh run per flag, so each keeps its evidence
# ---------------------------------------------------------------------------

# A percentage step never takes an ENABLED flag back down to a percentage: on
# a long-lived environment some of a wave may already be on (the rehearsal's
# database is shared with local development), and "progressive" only moves up.
declare -a LEFT=()
# Each flag-rollout.sh run signs in twice, and `THROTTLE_BUCKETS.auth` admits
# twenty logins a minute from one address: a whole wave in one go was refused
# at its seventh flag with a 429 (TASK-096). Seven seconds apart is at most
# eighteen a minute, with this script's own sign-in and the smoke run's beside it.
readonly PACE_SECONDS=7
FIRST=1
if ((SHOW_ONLY == 0 && OFF == 0)); then
  for flag in "${FLAGS[@]}"; do
    ((FIRST)) || sleep "$PACE_SECONDS"
    FIRST=0
    if ((ENABLE == 0)) && [[ "$(flag_state "$flag")" == enabled* ]]; then
      LEFT+=("$flag")
      detail "${flag} is already enabled; a --to step leaves it there"
      continue
    fi
    log "${flag}"
    if ((ENABLE)); then
      "${HERE}/flag-rollout.sh" --environment "$ENVIRONMENT" --namespace "$NAMESPACE" \
        --flag "$flag" --enable
    else
      "${HERE}/flag-rollout.sh" --environment "$ENVIRONMENT" --namespace "$NAMESPACE" \
        --flag "$flag" --to "$TO"
    fi || die "${flag} did not move; the rest of wave ${WAVE} was left where it was"
  done
fi

if ((OFF)); then
  for flag in "${FLAGS[@]}"; do
    status="$(curl -sS --max-time 25 -o "${TMP}/put" -w '%{http_code}' \
      -X PUT "${API}/admin/flags/${flag}" -H "Authorization: Bearer ${ADMIN_TOKEN}" \
      -H 'Content-Type: application/json' \
      -d '{"state":"disabled","rolloutPct":0,"targeting":{}}')"
    [[ $status == '200' ]] && pass "PUT /admin/flags/${flag} state=disabled" ||
      fail "PUT /admin/flags/${flag} -> ${status}: $(head -c 200 "${TMP}/put")"
  done
fi

show_list() {
  local label="$1"
  shift
  log "${label}"
  local flag
  for flag in "$@"; do detail "$(printf '%-24s %s' "$flag" "$(flag_state "$flag")")"; done
}

# What a wave step promised is checked against what the API stored.
if ((SHOW_ONLY == 0)); then
  for flag in "${FLAGS[@]}"; do
    got="$(flag_state "$flag")"
    if ((OFF)); then
      want='disabled 0'
    elif ((ENABLE)); then
      want='enabled 100'
    elif [[ " ${LEFT[*]} " == *" ${flag} "* ]]; then
      want="$(flag_state "$flag")"
    else
      want="rollout ${TO}"
    fi
    [[ $got == "$want" ]] && pass "${flag} reads back ${got}" ||
      fail "${flag} reads back '${got}', expected '${want}'"
  done
fi

show_list 'wave a' "${WAVE_A[@]}"
show_list 'wave b' "${WAVE_B[@]}"
show_list 'held (PRD §12 q864)' "${HELD[@]}"
detail "${#EARLIER[@]} more flags are decided by an earlier step or a later task; not touched here"

VG="$(flag_state virtual_goods)"
[[ $VG == disabled* ]] &&
  pass 'virtual_goods is disabled — coins wait for docs/legal/VIRTUAL-GOODS-SIGNOFF.md' ||
  fail "virtual_goods is '${VG}': coins may not go live before the legal sign-off"

# ---------------------------------------------------------------------------
# The gate between steps
# ---------------------------------------------------------------------------

if [[ -n $SMOKE_TAG ]] && ((FAILED == 0)); then
  log "smoke against ${SMOKE_TAG} after this step"
  "${HERE}/smoke.sh" --environment "$ENVIRONMENT" --namespace "$NAMESPACE" --tag "$SMOKE_TAG" &&
    pass "smoke passed after wave ${WAVE:-show}" ||
    fail "smoke failed after wave ${WAVE:-show} — put the wave back with --off"
fi

printf '\n%d passed, %d failed\n' "$PASSED" "$FAILED"
if ((FAILED)); then
  printf '\n%sphase-4 flag step failed:%s\n' "$C_RED" "$C_OFF" >&2
  printf '  · %s\n' "${FAILURES[@]}" >&2
  exit 1
fi
