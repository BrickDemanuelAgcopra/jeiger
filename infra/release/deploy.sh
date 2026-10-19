#!/usr/bin/env bash
# One release, into one environment, with a gate and a way back.
#
#   infra/release/deploy.sh --environment staging --tag v0.1.0-rc.1
#   infra/release/deploy.sh --environment prod --tag v0.1.0 --ingress
#   infra/release/deploy.sh --environment staging --tag v0.1.0-rc.2 --fail-smoke
#
# `deploy.yml` calls exactly this, and so does a human holding a kubeconfig.
# The logic is here rather than in the workflow because a rollback is the thing
# you need at three in the morning, and "open the Actions tab and read the YAML
# to work out what it would have run" is not a procedure.
#
# ## The two failures, and why they need different answers
#
#   · **The rollout never became healthy.** Pods crash-loop, a probe never
#     passes, the migration hook fails. `--rollback-on-failure` is Helm's own
#     answer and it is the right one: Helm knows the release is bad before it
#     ever finishes, and it puts back the previous revision itself. (In Helm 3
#     this flag was called `--atomic`.)
#
#   · **The rollout was healthy and the application is wrong.** Every pod is
#     ready, every probe passes, and login returns 500 because a migration
#     landed that the code does not match. Helm is finished and content by
#     then, so nothing Helm offers helps: this script runs `smoke.sh` after the
#     upgrade and rolls back on its verdict. That is the gap `--rollback-on-
#     failure` alone leaves, and it is where most bad releases actually live.
#
# ## What a rollback does NOT undo
#
# **Migrations.** The chart's hook is `pre-install,pre-upgrade` (see
# `templates/migrations-job.yaml`), so `helm rollback` runs no migration at all
# — deliberately, because a down-migration executed automatically during an
# incident is how data is lost. The consequence is a rule rather than a
# mechanism, and `docs/RELEASE.md` states it: **a migration must be backward-
# compatible with the release before it.** Expand, deploy, contract in a later
# release. A release that cannot honour that is a release that cannot be rolled
# back, and it should be shipped behind a flag instead.

source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

RELEASE_NAME='jeiger'
ENVIRONMENT=''
TAG=''
NAMESPACE=''
TIMEOUT='15m'
ROLLBACK=1
FAIL_SMOKE=0
# Passed to BOTH smoke runs — the release gate and the one that proves the
# rollback worked.
SMOKE_ARGS=()
EXTRA_VALUES=()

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
    --timeout)
      TIMEOUT="${2-}"
      shift 2
      ;;
    --release)
      RELEASE_NAME="${2-}"
      shift 2
      ;;
    # Extra values files, for the local rehearsal overlay. Repeatable.
    --values)
      EXTRA_VALUES+=("${2-}")
      shift 2
      ;;
    --ingress)
      SMOKE_ARGS+=(--ingress)
      shift
      ;;
    # Rehearsal: make the gate fail on purpose and watch the rollback happen.
    --fail-smoke)
      FAIL_SMOKE=1
      shift
      ;;
    # Escape hatch for an operator who wants the broken release left in place
    # to look at. Never passed by CI.
    --no-rollback)
      ROLLBACK=0
      shift
      ;;
    *) die "unknown argument: $1" ;;
  esac
done

require_environment "$ENVIRONMENT"
require_release_tag "$TAG"
require_cmd helm kubectl jq
NAMESPACE="${NAMESPACE:-$ENVIRONMENT}"
readonly RELEASE_NAME ENVIRONMENT TAG NAMESPACE TIMEOUT ROLLBACK FAIL_SMOKE

# `--fail-deliberately` belongs to the GATE run and to nothing else. Adding it
# to the shared arguments would make the post-rollback check fail too, and the
# rehearsal would then prove that a rollback cannot recover — the opposite of
# what it is for.
GATE_ARGS=("${SMOKE_ARGS[@]}")
((FAIL_SMOKE)) && GATE_ARGS+=(--fail-deliberately)

# ---------------------------------------------------------------------------
# Where we are starting from
# ---------------------------------------------------------------------------

# The revision to go back to, captured BEFORE the upgrade: at this moment
# exactly one revision has status `deployed`, and after the upgrade that is no
# longer true. Empty means there is no release here yet.
history="$(helm history "$RELEASE_NAME" -n "$NAMESPACE" -o json 2>/dev/null || printf '[]')"
PREVIOUS_REVISION="$(printf '%s' "$history" |
  jq -r '[.[] | select(.status == "deployed")] | last | .revision // empty')"
PREVIOUS_TAG=''
if [[ -n $PREVIOUS_REVISION ]]; then
  PREVIOUS_TAG="$(helm get values "$RELEASE_NAME" -n "$NAMESPACE" \
    --revision "$PREVIOUS_REVISION" -o json 2>/dev/null | jq -r '.global.tag // empty')"
  log "current release: revision ${PREVIOUS_REVISION} at ${PREVIOUS_TAG:-an unrecorded tag}"
else
  log "no release named ${RELEASE_NAME} in ${NAMESPACE} — this is a first install"
  # Its Ingresses are new, so their Certificates may be issued after the pods
  # are Ready: prod's first install failed smoke on one host that way (run
  # 38925381600). The gate waits for the edge, bounded; see smoke.sh's header.
  GATE_ARGS+=(--tls-wait 300)
fi

# The Ingress hosts the live release serves, read BEFORE the upgrade. A host an
# upgrade adds gets its Certificate issued from scratch, exactly like a first
# install's: v0.7.0-rc.1 added img-staging.brisrania.com (TASK-117e), and only
# the image check failing first kept smoke from reaching that host while its
# Certificate was still being issued. The same smoke reads the same hosts.
ingress_hosts() {
  kubectl get ingress -n "$NAMESPACE" \
    -o jsonpath='{range .items[*]}{range .spec.rules[*]}{.host}{"\n"}{end}{end}' | tr -d '\r'
}

# added_hosts <before> <after> — the hosts in <after> that <before> lacks, one per line.
added_hosts() {
  comm -13 <(printf '%s\n' "$1" | tr -d '\r' | grep . | sort -u) \
    <(printf '%s\n' "$2" | tr -d '\r' | grep . | sort -u)
}

HOSTS_BEFORE=''
if [[ -n $PREVIOUS_REVISION ]]; then HOSTS_BEFORE="$(ingress_hosts || true)"; fi

# ---------------------------------------------------------------------------
# The upgrade
# ---------------------------------------------------------------------------

helm_args=(
  upgrade --install "$RELEASE_NAME" "$(hostpath "$CHART_DIR")"
  --namespace "$NAMESPACE"
  --values "$(hostpath "$(values_file "$ENVIRONMENT")")"
  --set "global.tag=${TAG}"
  --wait --wait-for-jobs
  --rollback-on-failure
  --timeout "$TIMEOUT"
  # Ten is Helm's default and it is not enough to hold a week of releases plus
  # the rollbacks they caused, which is exactly the history an incident reads.
  --history-max 30
)
for extra in "${EXTRA_VALUES[@]}"; do
  helm_args+=(--values "$(hostpath "$extra")")
done

log "helm upgrade --install ${RELEASE_NAME} → ${NAMESPACE} at ${TAG}"
if ! helm "${helm_args[@]}"; then
  printf '\n%serror:%s the rollout did not become healthy.%s\n' "$C_RED" "$C_OFF" \
    "$([[ -n $PREVIOUS_REVISION ]] && printf ' Helm has put revision %s back.' "$PREVIOUS_REVISION")" >&2
  # By the time Helm returns, the rollback has scaled the failed ReplicaSets to
  # zero, so their pods are gone; the namespace's Warning events are the only
  # record left of WHY ("exceeded quota", a failing probe, a pull refused), and
  # they expire within the hour. v0.6.0-rc.6 lost its cause to exactly that
  # (TASK-108p), so print them into the job log while they still exist. The
  # deployer Role reads events, ReplicaSets and HPAs but not ResourceQuotas —
  # a quota refusal arrives here as a `FailedCreate` event's message.
  printf '\n==> Warning events in %s, newest last\n' "$NAMESPACE" >&2
  kubectl -n "$NAMESPACE" get events --field-selector type=Warning \
    --sort-by=.lastTimestamp >&2 || true
  printf '\n==> ReplicaSets and autoscalers in %s\n' "$NAMESPACE" >&2
  kubectl -n "$NAMESPACE" get replicasets,horizontalpodautoscalers -o wide >&2 || true
  printf '\nDiagnose further with:\n  kubectl -n %s get pods\n  helm history %s -n %s\n' \
    "$NAMESPACE" "$RELEASE_NAME" "$NAMESPACE" >&2
  exit 1
fi

NEW_REVISION="$(helm history "$RELEASE_NAME" -n "$NAMESPACE" -o json |
  jq -r '[.[] | select(.status == "deployed")] | last | .revision')"
log "revision ${NEW_REVISION} is deployed"

if [[ -n $PREVIOUS_REVISION ]]; then
  new_hosts="$(added_hosts "$HOSTS_BEFORE" "$(ingress_hosts || true)")"
  if [[ -n $new_hosts ]]; then
    log "this upgrade adds Ingress host(s) ${new_hosts//$'\n'/ }; the gate waits for their certificates, as on a first install"
    GATE_ARGS+=(--tls-wait 300)
  fi
fi

# ---------------------------------------------------------------------------
# The gate
# ---------------------------------------------------------------------------

log 'smoke'
if "${REPO_ROOT}/infra/release/smoke.sh" \
  --environment "$ENVIRONMENT" --tag "$TAG" --namespace "$NAMESPACE" \
  "${GATE_ARGS[@]}"; then
  log "released ${TAG} to ${ENVIRONMENT} (revision ${NEW_REVISION})"
  exit 0
fi

# ---------------------------------------------------------------------------
# The way back
# ---------------------------------------------------------------------------

printf '\n%s==> the smoke suite failed against %s%s\n' "$C_RED" "$TAG" "$C_OFF" >&2

if ((!ROLLBACK)); then
  warn '--no-rollback: leaving the release in place for diagnosis'
  exit 1
fi

if [[ -z $PREVIOUS_REVISION ]]; then
  # The one case where there is genuinely nothing to do, and saying so is the
  # whole job: rolling "back" from a first install means uninstalling, which
  # would take the namespace's Secrets and PVC references with it and is a
  # decision for a human.
  printf '%serror:%s this was a first install — there is no previous revision to return to.\n' \
    "$C_RED" "$C_OFF" >&2
  printf 'The failed release is still in %s. Uninstall it deliberately, or fix forward:\n' "$NAMESPACE" >&2
  printf '  helm uninstall %s -n %s\n' "$RELEASE_NAME" "$NAMESPACE" >&2
  exit 1
fi

log "rolling back to revision ${PREVIOUS_REVISION} (${PREVIOUS_TAG:-tag unknown})"
if ! helm rollback "$RELEASE_NAME" "$PREVIOUS_REVISION" -n "$NAMESPACE" \
  --wait --wait-for-jobs --timeout "$TIMEOUT"; then
  printf '%serror:%s THE ROLLBACK ALSO FAILED. %s is in an unknown state and needs a human.\n' \
    "$C_RED" "$C_OFF" "$NAMESPACE" >&2
  exit 2
fi

if [[ -z $PREVIOUS_TAG ]]; then
  warn "revision ${PREVIOUS_REVISION} recorded no global.tag, so the rollback cannot be smoke-tested"
  exit 1
fi

# The rollback is not finished because Helm says so. It is finished when the
# environment passes the same gate the release failed — otherwise "we rolled
# back" is a claim rather than a fact.
#
# `--no-ingress`, last, so it wins over an `--ingress` this run was given. The
# question here is whether the APPLICATION recovered; a certificate or a DNS
# record that was already broken would answer "no" and escalate a successful
# rollback to "needs a human", which is the one conclusion that must stay
# meaningful. The release's own gate a moment ago ran with the edge included.
log "smoke, against the restored ${PREVIOUS_TAG}"
if "${REPO_ROOT}/infra/release/smoke.sh" \
  --environment "$ENVIRONMENT" --tag "$PREVIOUS_TAG" --namespace "$NAMESPACE" \
  "${SMOKE_ARGS[@]}" --no-ingress; then
  printf '\n%s==>%s %s was NOT released. %s is healthy on %s again.\n' \
    "$C_YELLOW" "$C_OFF" "$TAG" "$ENVIRONMENT" "$PREVIOUS_TAG" >&2
  exit 1
fi

printf '%serror:%s rolled back to %s and the smoke suite still fails. %s needs a human.\n' \
  "$C_RED" "$C_OFF" "$PREVIOUS_TAG" "$NAMESPACE" >&2
exit 2
