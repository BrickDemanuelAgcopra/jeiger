#!/usr/bin/env bash
# The engine behind phaseN-flags.sh. Sourced, never executed.
#
# A phase's flags are turned on progressively: one wave at a time, each flag
# 10% -> 100% -> enabled, with the smoke gate between steps. Each phaseN-flags.sh
# sources this file, declares its four lists and its hold reference, and calls
# `phase_flags_main <N> "$@"`:
#
#   readonly WAVE_A=( … )   readonly WAVE_B=( … )
#   readonly HELD=( … )     readonly EARLIER=( … )
#   readonly HELD_WHY='PRD §12 q…'
#
# Split out of phase4-flags.sh at P108 · TASK-108, when Phase 5 needed the same
# order, read-back and gate over different lists (PRD §12 q1204). Everything
# below is that script's body, unchanged but for the phase number.
#
# ## Why a wrapper and not a new rollout
#
# `flag-rollout.sh` already does the part that is hard: it writes, reads back,
# computes the share the shipped `rolloutBucket` puts in, and asks the live API
# whether one real user's bucket agrees. This file only decides ORDER — which
# flags move together, and that a wave does not move until the gate passed —
# and it calls that script once per flag so each step keeps its own evidence.
#
# ## Credentials
#
#   SMOKE_ADMIN_EMAIL / SMOKE_ADMIN_PASSWORD   writes the flags
#   SMOKE_USER_EMAIL / SMOKE_USER_PASSWORD     flag-rollout.sh's bucket probe; smoke

source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

phase_flags_main() {
  local PHASE="$1"
  shift

  local ENVIRONMENT='' NAMESPACE='' WAVE='' TO='' SMOKE_TAG='' API_URL=''
  local ENABLE=0 OFF=0 SHOW_ONLY=0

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
      --api-url)
        API_URL="${2-}"
        shift 2
        ;;
      *) die "unknown argument: $1" ;;
    esac
  done

  require_environment "$ENVIRONMENT"
  NAMESPACE="${NAMESPACE:-$ENVIRONMENT}"
  [[ -z $SMOKE_TAG ]] || require_release_tag "$SMOKE_TAG"
  # --api-url (lib.sh, R5): no kubectl here, so the gate between steps cannot
  # be smoke.sh, which port-forwards to every deployable. SMOKE_COMMAND is the
  # command that runs it where kubectl is (an ssh to jeiger-1); it must exit 0
  # for the step to pass, exactly as smoke.sh's own exit decides it otherwise.
  local -a FORWARD_ARGS=()
  if [[ -n $API_URL ]]; then
    require_api_url "$API_URL" "$ENVIRONMENT"
    require_cmd curl jq node
    FORWARD_ARGS=(--api-url "$API_URL")
    [[ -z $SMOKE_TAG || -n ${SMOKE_COMMAND-} ]] ||
      die '--api-url with --smoke-tag needs SMOKE_COMMAND: the smoke run that reaches the cluster (docs/RELEASE.md).'
  else
    require_cmd kubectl curl jq node
  fi

  local -a FLAGS=()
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

  PASSED=0
  FAILED=0
  FAILURES=()

  TMP="$(mktemp -d)"
  FORWARD_PID=''
  trap 'phase_flags_cleanup' EXIT

  local HERE
  HERE="$(dirname "${BASH_SOURCE[0]}")"

  # -------------------------------------------------------------------------
  # A session of our own: the states before a step, --off, and the read-back
  # -------------------------------------------------------------------------

  open_api "$NAMESPACE" "$API_URL"

  [[ -n ${SMOKE_ADMIN_EMAIL-} && -n ${SMOKE_ADMIN_PASSWORD-} ]] ||
    die 'SMOKE_ADMIN_EMAIL and SMOKE_ADMIN_PASSWORD are required.'
  ADMIN_TOKEN="$(curl -sS --max-time 25 -X POST "${API}/auth/login" \
    -H 'Content-Type: application/json' \
    -d "$(jq -nc --arg e "$SMOKE_ADMIN_EMAIL" --arg p "$SMOKE_ADMIN_PASSWORD" \
      '{email: $e, password: $p}')" | jq -er '.tokens.accessToken')" ||
    die "could not sign in as ${SMOKE_ADMIN_EMAIL}"

  # -------------------------------------------------------------------------
  # The steps — one flag-rollout.sh run per flag, so each keeps its evidence
  # -------------------------------------------------------------------------

  # A percentage step never takes an ENABLED flag back down to a percentage: on
  # a long-lived environment some of a wave may already be on (the rehearsal's
  # database is shared with local development), and "progressive" only moves up.
  local -a LEFT=()
  # Each flag-rollout.sh run signs in twice, and `THROTTLE_BUCKETS.auth` admits
  # twenty logins a minute from one address: a whole wave in one go was refused
  # at its seventh flag with a 429 (TASK-096). Seven seconds apart is at most
  # eighteen a minute, with this script's own sign-in and the smoke run's beside it.
  local -r PACE_SECONDS=7
  local FIRST=1 flag status got want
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
          --flag "$flag" --enable "${FORWARD_ARGS[@]}"
      else
        "${HERE}/flag-rollout.sh" --environment "$ENVIRONMENT" --namespace "$NAMESPACE" \
          --flag "$flag" --to "$TO" "${FORWARD_ARGS[@]}"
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
  show_list "held (${HELD_WHY})" "${HELD[@]}"
  detail "${#EARLIER[@]} more flags are decided by another phase's step or a later task; not touched here"

  local VG
  VG="$(flag_state virtual_goods)"
  [[ $VG == disabled* ]] &&
    pass 'virtual_goods is disabled — coins wait for docs/legal/VIRTUAL-GOODS-SIGNOFF.md' ||
    fail "virtual_goods is '${VG}': coins may not go live before the legal sign-off"

  # -------------------------------------------------------------------------
  # The gate between steps
  # -------------------------------------------------------------------------

  if [[ -n $SMOKE_TAG ]] && ((FAILED == 0)); then
    log "smoke against ${SMOKE_TAG} after this step${API_URL:+ (SMOKE_COMMAND)}"
    if [[ -n $API_URL ]]; then
      bash -c "$SMOKE_COMMAND"
    else
      "${HERE}/smoke.sh" --environment "$ENVIRONMENT" --namespace "$NAMESPACE" --tag "$SMOKE_TAG"
    fi &&
      pass "smoke passed after wave ${WAVE:-show}" ||
      fail "smoke failed after wave ${WAVE:-show} — put the wave back with --off"
  fi

  printf '\n%d passed, %d failed\n' "$PASSED" "$FAILED"
  if ((FAILED)); then
    printf '\n%sphase-%s flag step failed:%s\n' "$C_RED" "$PHASE" "$C_OFF" >&2
    printf '  · %s\n' "${FAILURES[@]}" >&2
    exit 1
  fi
}

pass() {
  PASSED=$((PASSED + 1))
  printf '  %sPASS%s  %s\n' "$C_GREEN" "$C_OFF" "$1"
}
fail() {
  FAILED=$((FAILED + 1))
  FAILURES+=("$1")
  printf '  %sFAIL%s  %s\n' "$C_RED" "$C_OFF" "$1"
}

phase_flags_cleanup() {
  [[ -n ${FORWARD_PID-} ]] && kill "$FORWARD_PID" 2>/dev/null
  rm -rf "${TMP-}"
}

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

show_list() {
  local label="$1"
  shift
  log "${label}"
  local flag
  for flag in "$@"; do detail "$(printf '%-24s %s' "$flag" "$(flag_state "$flag")")"; done
}
