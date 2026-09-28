#!/usr/bin/env bash
# Move one percentage rollout, and verify it actually moved.
#
#   infra/release/flag-rollout.sh --environment staging --flag masonry_home_v2 --to 10
#   infra/release/flag-rollout.sh --environment staging --flag masonry_home_v2 --to 100
#   infra/release/flag-rollout.sh --environment staging --flag masonry_home_v2 --enable
#   infra/release/flag-rollout.sh --environment staging --flag masonry_home_v2 --show
#
# ## `--to 100` is NOT the end of a rollout. `--enable` is.
#
# `evaluateFlag` resolves a `rollout` flag as
# `context.userId !== undefined && isInRollout(...)`, so an ANONYMOUS caller
# gets `false` at every percentage including a hundred — there is no identity to
# bucket, and `flags.controller.ts` says so.
#
# For most flags that is irrelevant. For `masonry_home_v2` it is the whole
# product: the masonry feed is the landing page for signed-out visitors, which is
# the stated reason `/flags/evaluate` is `@Public()` at all. Left at
# `rollout 100` the home page is a 403 for everybody who is not logged in, and
# every signed-in check says the rollout is complete.
#
# So PDD §19 step 1's "10% -> 100%" finishes with a third step this script makes
# explicit, and `--to 100` warns when it is skipped.
#
# P41b · TASK-041b. PDD §19 step 1: "masonry behind `masonry_home_v2` at 10% →
# 100%". This is that sentence as a command.
#
# ## Why it is a script and not two lines of `curl` in a runbook
#
# Because `PUT /admin/flags/:key` returning 200 proves almost nothing. Three
# things can be true at once: the write landed, the flag is still off for
# everybody, and nobody notices for a week.
#
#   · `state: 'disabled'` means NEVER, whatever `rolloutPct` says (`flags.ts`).
#     A flag left disabled at 10% is a rollout that silently is not one, and the
#     admin console's own response would look perfectly healthy.
#   · A percentage is not a promise about any individual. Somebody checking "is
#     it on for me?" at 10% gets a no nine times in ten, concludes the rollout
#     is broken, and dials it back.
#   · `Principal.roles` and the flag cache are per-request and per-pod, so
#     "it worked when I tried it" is not the same as "it is live".
#
# So the script writes, reads back, and then answers both questions a rollout
# actually raises: *what share of users is in*, and *is this particular user in*.
#
# ## How the share is verified
#
# `GET /flags/evaluate` resolves for the CALLER, and an anonymous caller resolves
# every rollout flag to false — there is no identity to bucket. Measuring a
# realised share over the wire would therefore need one authenticated account per
# sample, which is not a thing anybody can arrange for a two-thousand-sample
# check.
#
# So the share is computed from `rolloutBucket` — the SHIPPED function, imported
# out of `apps/api/dist`, not a reimplementation of it here — over N synthetic
# ids. That is a statement about the algorithm the API runs.
#
# What makes it a statement about the DEPLOYMENT is the second half: the same
# local computation predicts the answer for the one user id we have in hand (the
# smoke consumer, whose id comes back from its own login), and the script then
# asks the live API whether it agrees — through `/flags/evaluate` *and* through
# `GET /feed/masonry`, which is the capability the flag actually gates. A
# disagreement there is the bug this exists to find.
#
# ## Credentials
#
#   SMOKE_ADMIN_EMAIL / SMOKE_ADMIN_PASSWORD   writes the flag
#   SMOKE_USER_EMAIL / SMOKE_USER_PASSWORD     the user the prediction is checked against
#
# The same two accounts the release gate uses (`STAGING_ACCOUNTS`), for the same
# reason: an environment that has them has everything this needs.

source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

ENVIRONMENT=''
FLAG=''
TO=''
SAMPLES=2000
SHOW_ONLY=0
ENABLE=0
NAMESPACE=''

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
    --flag)
      FLAG="${2-}"
      shift 2
      ;;
    --to)
      TO="${2-}"
      shift 2
      ;;
    --samples)
      SAMPLES="${2-}"
      shift 2
      ;;
    --enable)
      ENABLE=1
      shift
      ;;
    --show)
      SHOW_ONLY=1
      shift
      ;;
    *) die "unknown argument: $1" ;;
  esac
done

require_environment "$ENVIRONMENT"
[[ -n $FLAG ]] || die 'usage: flag-rollout.sh --environment <env> --flag <key> [--to <0-100> | --show]'
((SHOW_ONLY || ENABLE)) || [[ $TO =~ ^([0-9]|[1-9][0-9]|100)$ ]] ||
  die "--to must be a whole percent from 0 to 100; got '${TO}'"
require_cmd kubectl curl node

NAMESPACE="${NAMESPACE:-$ENVIRONMENT}"
readonly ENVIRONMENT FLAG TO SAMPLES SHOW_ONLY ENABLE NAMESPACE

# The same two counters and the same two words `smoke.sh` prints, defined here
# rather than moved into `lib.sh`: `smoke.sh` also carries a `LAST_OK` its
# conditional checks read, and lifting half of that arrangement into a shared
# file would leave the other half looking arbitrary. Two small copies beat one
# shared abstraction that fits neither caller.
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

# `login <email> <password>` — echoes `<accessToken> <userId>`, or dies.
login() {
  local email="$1" password="$2" body
  body="$(curl -sS --max-time 25 -X POST "${API}/auth/login" \
    -H 'Content-Type: application/json' \
    -d "{\"email\":$(json_string "$email"),\"password\":$(json_string "$password")}")" ||
    die "POST /auth/login for ${email} did not complete"

  printf '%s' "$body" | node -e '
    let raw = "";
    process.stdin.on("data", (chunk) => (raw += chunk)).on("end", () => {
      let parsed;
      try { parsed = JSON.parse(raw); } catch { process.exit(3); }
      // An account with a second factor answers a CHALLENGE and no tokens, which
      // is the failure PRD §12 q204 records: it is indistinguishable from a
      // broken login unless somebody says so out loud.
      if (parsed.mfa || parsed.challengeId) {
        process.stderr.write("the account answered an MFA challenge rather than a session\n");
        process.exit(4);
      }
      const token = parsed.tokens?.accessToken;
      if (!token) { process.stderr.write(raw.slice(0, 200) + "\n"); process.exit(5); }
      console.log(`${token} ${parsed.user.id}`);
    });
  ' || die "could not sign in as ${email}"
}

json_string() { printf '%s' "$1" | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>process.stdout.write(JSON.stringify(d)))'; }

[[ -n ${SMOKE_ADMIN_EMAIL-} && -n ${SMOKE_ADMIN_PASSWORD-} ]] ||
  die 'SMOKE_ADMIN_EMAIL and SMOKE_ADMIN_PASSWORD are required — this writes a flag.'

SESSION="$(login "$SMOKE_ADMIN_EMAIL" "$SMOKE_ADMIN_PASSWORD")" || exit 1
read -r ADMIN_TOKEN _ <<<"$SESSION"
pass "signed in as ${SMOKE_ADMIN_EMAIL}"

# ---------------------------------------------------------------------------
# The write, and the read-back
# ---------------------------------------------------------------------------

if ((SHOW_ONLY == 0)); then
  # `state` explicitly, every time. The commonest way to get a rollout wrong is
  # to change only the percentage and leave `disabled` in place, which is a
  # rollout that is off for everybody and looks perfectly configured.
  if ((ENABLE)); then
    WANT_STATE='enabled'
    WANT_PCT=100
  else
    WANT_STATE='rollout'
    WANT_PCT="$TO"
  fi

  status="$(curl -sS --max-time 25 -o "${TMP}/put" -w '%{http_code}' \
    -X PUT "${API}/admin/flags/${FLAG}" \
    -H "Authorization: Bearer ${ADMIN_TOKEN}" \
    -H 'Content-Type: application/json' \
    -d "{\"state\":\"${WANT_STATE}\",\"rolloutPct\":${WANT_PCT},\"targeting\":{}}")"
  [[ $status == '200' ]] ||
    die "PUT /admin/flags/${FLAG} -> ${status}: $(head -c 200 "${TMP}/put")"
  pass "PUT /admin/flags/${FLAG} state=${WANT_STATE} rolloutPct=${WANT_PCT}"
fi

curl -sS --max-time 25 -o "${TMP}/flag" -w '' \
  -H "Authorization: Bearer ${ADMIN_TOKEN}" "${API}/admin/flags/${FLAG}"

read -r LIVE_STATE LIVE_PCT <<<"$(
  node -e '
    const { readFileSync } = require("node:fs");
    const row = JSON.parse(readFileSync(process.argv[1], "utf8"));
    console.log(`${row.state} ${row.rolloutPct}`);
  ' "${TMP}/flag"
)" || die "GET /admin/flags/${FLAG} did not return a flag"

case "$LIVE_STATE" in
  enabled)
    # The end state. `evaluateFlag` returns true before it ever looks at a user,
    # so this is the only state an ANONYMOUS visitor resolves to true — and the
    # only one under which a signed-out landing page works.
    pass "${FLAG} reads back as enabled — on for everyone, signed in or not"
    ;;
  rollout)
    pass "${FLAG} reads back as ${LIVE_STATE} at ${LIVE_PCT}%"
    if ((LIVE_PCT == 100)); then
      warn "${FLAG} is at rollout 100%, which is NOT the same as enabled: an anonymous
caller has no id to bucket, so evaluateFlag answers false for every signed-out
visitor at any percentage. Finish with --enable."
    fi
    ;;
  *)
    fail "${FLAG} is '${LIVE_STATE}' — a disabled flag is off for everyone whatever its percentage"
    ;;
esac

# ---------------------------------------------------------------------------
# The realised share, from the shipped bucketing
# ---------------------------------------------------------------------------

ROLLOUT_MODULE="${REPO_ROOT}/apps/api/dist/modules/flags/rollout.js"
[[ -f $ROLLOUT_MODULE ]] ||
  die "apps/api is not built: ${ROLLOUT_MODULE} is missing. Run \`pnpm --filter api build\`."

# `enabled` has no share to realise — `evaluateFlag` returns true before it looks
# at a user at all — so computing one would be a check that always passes and
# therefore asserts nothing.
if [[ $LIVE_STATE == 'enabled' ]]; then
  detail 'state is `enabled`: no bucketing to verify, it is on for everyone'
  printf '\n%d passed, %d failed\n' "$PASSED" "$FAILED"
  ((FAILED)) && exit 1
  log "${FLAG} is enabled in ${NAMESPACE}"
  exit 0
fi

log "realised share over ${SAMPLES} synthetic ids"
node --input-type=module -e '
  const { pathToFileURL } = await import("node:url");
  // `node -e` has no script path, so the first user argument is argv[1] and not
  // argv[2]. Getting this wrong made `modulePath` the flag name and produced
  // `ERR_MODULE_NOT_FOUND file://masonry_home_v2/`, which names neither mistake.
  const [modulePath, flag, pct, samples] = process.argv.slice(1);
  // The SHIPPED function, not a copy of it. A reimplementation here would agree
  // with the API right up until somebody changed one of them.
  // `pathToFileURL`, not string concatenation: on Windows the path starts
  // `C:/…` and `file://C:/…` parses `C:` as the HOST, so the import resolves to
  // nothing with an error that mentions neither the drive nor the file.
  const { isInRollout } = await import(pathToFileURL(modulePath).href);

  let inside = 0;
  const total = Number(samples);
  for (let i = 0; i < total; i += 1) {
    if (isInRollout(`rollout-probe-${i}`, flag, Number(pct))) inside += 1;
  }
  const realised = (inside / total) * 100;
  const target = Number(pct);
  // The FLAG-1 acceptance criterion is "within +/-2% at 10 000 users", and
  // rollout.ts explains why the quantisation inside that is negligible: 10 000
  // buckets, so the slack is sampling noise rather than rounding.
  //
  // 200 / sqrt(n) is therefore EXACTLY 2 at the sample size the requirement
  // names, and widens only below it: a smaller sample has more noise and
  // deserves more slack, but the published number must not be loosened at the
  // size it was published for. An earlier 300 / sqrt(n) gave +/-3 at 10 000,
  // which would have accepted a distribution FLAG-1 rejects.
  //
  // No apostrophes in this block on purpose. It lives inside a single-quoted
  // shell string, and one unescaped apostrophe ends the string mid-script.
  const tolerance = 200 / Math.sqrt(total);
  const ok = Math.abs(realised - target) <= tolerance;
  console.log(`${ok ? "PASS" : "FAIL"} ${realised.toFixed(2)} ${target} ${tolerance.toFixed(2)} ${inside}`);
' "$ROLLOUT_MODULE" "$FLAG" "$LIVE_PCT" "$SAMPLES" >"${TMP}/share" ||
  die 'the rollout computation failed'

read -r VERDICT REALISED TARGET TOLERANCE INSIDE <"${TMP}/share"
if [[ $VERDICT == 'PASS' ]]; then
  pass "${INSIDE}/${SAMPLES} in the rollout = ${REALISED}% against a target of ${TARGET}% (±${TOLERANCE})"
else
  fail "realised share ${REALISED}% is outside ±${TOLERANCE} of ${TARGET}%"
fi

# ---------------------------------------------------------------------------
# …and whether the LIVE API agrees about one real user
# ---------------------------------------------------------------------------

if [[ -n ${SMOKE_USER_EMAIL-} && -n ${SMOKE_USER_PASSWORD-} ]]; then
  SESSION="$(login "$SMOKE_USER_EMAIL" "$SMOKE_USER_PASSWORD")" || exit 1
  read -r USER_TOKEN USER_ID <<<"$SESSION"

  EXPECTED="$(
    node --input-type=module -e '
      const { pathToFileURL } = await import("node:url");
      const [modulePath, flag, pct, userId] = process.argv.slice(1);
      const { isInRollout } = await import(pathToFileURL(modulePath).href);
      console.log(isInRollout(userId, flag, Number(pct)) ? "true" : "false");
    ' "$ROLLOUT_MODULE" "$FLAG" "$LIVE_PCT" "$USER_ID"
  )"

  curl -sS --max-time 25 -o "${TMP}/evaluate" -H "Authorization: Bearer ${USER_TOKEN}" \
    "${API}/flags/evaluate"
  ACTUAL="$(
    node -e '
      const { readFileSync } = require("node:fs");
      const body = JSON.parse(readFileSync(process.argv[1], "utf8"));
      console.log(String(body.flags?.[process.argv[2]] ?? "absent"));
    ' "${TMP}/evaluate" "$FLAG"
  )"

  if [[ $ACTUAL == "$EXPECTED" ]]; then
    pass "/flags/evaluate agrees with the shipped bucketing for ${SMOKE_USER_EMAIL}: ${ACTUAL}"
  else
    fail "/flags/evaluate says ${ACTUAL} for ${SMOKE_USER_EMAIL}; the bucketing says ${EXPECTED}"
  fi

  # The capability the flag actually gates. `masonry_home_v2` is the only flag
  # today with an endpoint of its own, so this runs when it is the subject and is
  # skipped — visibly — otherwise.
  if [[ $FLAG == 'masonry_home_v2' ]]; then
    feed="$(curl -sS --max-time 25 -o "${TMP}/feed" -w '%{http_code}' \
      -H "Authorization: Bearer ${USER_TOKEN}" "${API}/feed/masonry")"
    want=$([[ $EXPECTED == 'true' ]] && printf '200' || printf '403')
    if [[ $feed == "$want" ]]; then
      pass "GET /feed/masonry -> ${feed}, which is what a ${EXPECTED} bucket means"
    else
      fail "GET /feed/masonry -> ${feed}, expected ${want} for a ${EXPECTED} bucket: $(head -c 160 "${TMP}/feed")"
    fi
  fi
else
  warn 'SMOKE_USER_EMAIL / SMOKE_USER_PASSWORD unset: the share was computed but no live
user was checked against it, so this run did not prove the deployment agrees.'
fi

printf '\n%d passed, %d failed\n' "$PASSED" "$FAILED"
if ((FAILED)); then
  printf '\n%sflag rollout failed:%s\n' "$C_RED" "$C_OFF" >&2
  printf '  · %s\n' "${FAILURES[@]}" >&2
  exit 1
fi
log "${FLAG} is at ${LIVE_PCT}% in ${NAMESPACE}"
