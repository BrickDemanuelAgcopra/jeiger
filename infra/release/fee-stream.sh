#!/usr/bin/env bash
# PDD §19 step 4 — "Expand streams in `fee_schedule` without deploys as
# partners and regions onboard" — proved, not asserted.
#
#   infra/release/fee-stream.sh --environment staging --stream gift_fee \
#     --region CA --fee-type pct --value 500 --currency CAD --amount 10000
#   … --keep      leave the row in force (default: deactivate it again)
#
# P96 · TASK-096. The sentence has two halves and a console can only show the
# first. "Expand streams" is one `POST /admin/fee-schedule` — audited, never an
# edit (a price change is a new row; `admin-fees.controller.ts`). "Without
# deploys" is the claim worth evidence: that the running pods, with the
# release they already have, charge the new price on the next request.
#
# So the script asks the SAME resolver a charge runs (`GET
# /admin/fee-schedule/preview`) three times — before, after the write, after
# the deactivation — for the onboarded region AND for a region that did not
# onboard, and it records the Helm revision and every api-core pod's name and
# restart count before and after. The price moves; the other region does not;
# nothing was deployed or restarted in between.
#
# A fresh deployment prices no stream at all (PRD §12 q33, q789), so on one the
# "before" answer is a fee of 0 and the ladder is empty.
#
# ## Credentials
#
#   SMOKE_ADMIN_EMAIL / SMOKE_ADMIN_PASSWORD   the Super Admin (`permission.finance.manage`)

source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

ENVIRONMENT=''
NAMESPACE=''
STREAM=''
REGION=''
FEE_TYPE='pct'
VALUE=''
CURRENCY=''
AMOUNT='10000'
KEEP=0
# The region that did not onboard: the price there must not move.
readonly CONTROL_REGION='US'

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
    --stream)
      STREAM="${2-}"
      shift 2
      ;;
    --region)
      REGION="${2-}"
      shift 2
      ;;
    --fee-type)
      FEE_TYPE="${2-}"
      shift 2
      ;;
    --value)
      VALUE="${2-}"
      shift 2
      ;;
    --currency)
      CURRENCY="${2-}"
      shift 2
      ;;
    --amount)
      AMOUNT="${2-}"
      shift 2
      ;;
    --keep)
      KEEP=1
      shift
      ;;
    *) die "unknown argument: $1" ;;
  esac
done

require_environment "$ENVIRONMENT"
require_cmd kubectl helm curl jq
[[ -n $STREAM ]] || die '--stream is required (a FEE_STREAMS value)'
[[ $REGION =~ ^[A-Z]{2}$ ]] || die "--region must be an ISO-3166-1 alpha-2 code; got '${REGION}'"
[[ $REGION != "$CONTROL_REGION" ]] || die "--region ${CONTROL_REGION} is the control region"
[[ $FEE_TYPE == 'pct' || $FEE_TYPE == 'fixed' ]] || die '--fee-type must be pct or fixed'
[[ $VALUE =~ ^[0-9]+$ ]] || die '--value is basis points (pct) or minor units (fixed)'
[[ $CURRENCY =~ ^[A-Z]{3}$ ]] || die '--currency must be ISO-4217'
[[ $AMOUNT =~ ^[1-9][0-9]*$ ]] || die '--amount is a positive integer in minor units'
NAMESPACE="${NAMESPACE:-$ENVIRONMENT}"
readonly ENVIRONMENT NAMESPACE STREAM REGION FEE_TYPE VALUE CURRENCY AMOUNT KEEP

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

# "What is deployed": the Helm revision plus every api-core pod and its restarts.
deployed() {
  printf 'revision=%s pods=%s' \
    "$(helm status jeiger -n "$NAMESPACE" -o json | jq -r '.version')" \
    "$(kubectl get pods -n "$NAMESPACE" -l app.kubernetes.io/name=api-core -o json |
      jq -r '[.items[] | "\(.metadata.name):\([.status.containerStatuses[]?.restartCount] | add // 0)"] | sort | join(",")')"
}
BEFORE_DEPLOYED="$(deployed)"
detail "before: ${BEFORE_DEPLOYED}"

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

[[ -n ${SMOKE_ADMIN_EMAIL-} && -n ${SMOKE_ADMIN_PASSWORD-} ]] ||
  die 'SMOKE_ADMIN_EMAIL and SMOKE_ADMIN_PASSWORD are required.'
ADMIN_TOKEN="$(curl -sS --max-time 25 -X POST "${API}/auth/login" \
  -H 'Content-Type: application/json' \
  -d "$(jq -nc --arg e "$SMOKE_ADMIN_EMAIL" --arg p "$SMOKE_ADMIN_PASSWORD" \
    '{email: $e, password: $p}')" | jq -er '.tokens.accessToken')" ||
  die "could not sign in as ${SMOKE_ADMIN_EMAIL}"
pass "signed in as ${SMOKE_ADMIN_EMAIL}"

# `preview <region>` — "<status> <feeAmount|reason> <winning row id|->".
preview() {
  local status
  status="$(curl -sS --max-time 25 -o "${TMP}/preview" -w '%{http_code}' -G \
    -H "Authorization: Bearer ${ADMIN_TOKEN}" "${API}/admin/fee-schedule/preview" \
    --data-urlencode "stream=${STREAM}" --data-urlencode "region=$1" \
    --data-urlencode "amount=${AMOUNT}" --data-urlencode "currency=${CURRENCY}")"
  if [[ $status == '200' ]]; then
    jq -r '"200 \(.feeAmount) \(.candidates[0].id // "-")"' "${TMP}/preview"
  else
    printf '%s %s -' "$status" "$(jq -r '.reason // .message // "?"' "${TMP}/preview" 2>/dev/null)"
  fi
}

BEFORE="$(preview "$REGION")"
BEFORE_CONTROL="$(preview "$CONTROL_REGION")"
detail "before: ${REGION} -> ${BEFORE}   ${CONTROL_REGION} -> ${BEFORE_CONTROL}"

# ---------------------------------------------------------------------------
# The expansion: one row, effective now
# ---------------------------------------------------------------------------

status="$(curl -sS --max-time 25 -o "${TMP}/row" -w '%{http_code}' -X POST \
  "${API}/admin/fee-schedule" -H "Authorization: Bearer ${ADMIN_TOKEN}" \
  -H 'Content-Type: application/json' \
  -d "$(jq -nc --arg stream "$STREAM" --arg region "$REGION" --arg type "$FEE_TYPE" \
    --argjson value "$VALUE" --arg currency "$CURRENCY" \
    --arg at "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
    '{stream: $stream, region: $region, feeType: $type, value: $value,
      currency: $currency, effectiveDate: $at,
      note: "PDD section 19 step 4 probe (infra/release/fee-stream.sh)"}')")"
[[ $status == '201' ]] || die "POST /admin/fee-schedule -> ${status}: $(head -c 300 "${TMP}/row")"
ROW_ID="$(jq -r '.id' "${TMP}/row")"
pass "POST /admin/fee-schedule ${STREAM} ${REGION} ${FEE_TYPE} ${VALUE} ${CURRENCY} -> ${ROW_ID}"

if [[ $FEE_TYPE == 'pct' ]]; then EXPECTED=$((AMOUNT * VALUE / 10000)); else EXPECTED="$VALUE"; fi

AFTER="$(preview "$REGION")"
read -r a_status a_fee a_row <<<"$AFTER"
[[ $a_status == '200' && $a_row == "$ROW_ID" && $a_fee == "$EXPECTED" ]] &&
  pass "${REGION}: the resolver now charges ${a_fee} on ${AMOUNT} ${CURRENCY}, from the new row" ||
  fail "${REGION}: preview answered '${AFTER}', expected '200 ${EXPECTED} ${ROW_ID}'"

AFTER_CONTROL="$(preview "$CONTROL_REGION")"
[[ $AFTER_CONTROL == "$BEFORE_CONTROL" ]] &&
  pass "${CONTROL_REGION}: unchanged (${AFTER_CONTROL}) — the row reached only the region it names" ||
  fail "${CONTROL_REGION}: moved from '${BEFORE_CONTROL}' to '${AFTER_CONTROL}'"

# ---------------------------------------------------------------------------
# …and back, unless the row is meant to stay
# ---------------------------------------------------------------------------

if ((KEEP == 0)); then
  status="$(curl -sS --max-time 25 -o /dev/null -w '%{http_code}' -X DELETE \
    -H "Authorization: Bearer ${ADMIN_TOKEN}" "${API}/admin/fee-schedule/${ROW_ID}")"
  [[ $status =~ ^2 ]] && pass "DELETE /admin/fee-schedule/${ROW_ID} (deactivated; the row stays readable)" ||
    fail "DELETE /admin/fee-schedule/${ROW_ID} -> ${status}"
  RESTORED="$(preview "$REGION")"
  [[ $RESTORED == "$BEFORE" ]] && pass "${REGION}: back to '${RESTORED}'" ||
    fail "${REGION}: answered '${RESTORED}' after the deactivation, expected '${BEFORE}'"
else
  warn "--keep: ${ROW_ID} stays in force in ${NAMESPACE}"
fi

AFTER_DEPLOYED="$(deployed)"
[[ $AFTER_DEPLOYED == "$BEFORE_DEPLOYED" ]] &&
  pass "nothing was deployed or restarted: ${AFTER_DEPLOYED}" ||
  fail "the deployment changed during the probe: '${BEFORE_DEPLOYED}' -> '${AFTER_DEPLOYED}'"

printf '\n%d passed, %d failed\n' "$PASSED" "$FAILED"
if ((FAILED)); then
  printf '\n%sfee-stream probe failed:%s\n' "$C_RED" "$C_OFF" >&2
  printf '  · %s\n' "${FAILURES[@]}" >&2
  exit 1
fi
