#!/usr/bin/env bash
# The two GitHub Environments `deploy.yml` deploys into, as a script.
#
#   gh auth login                         # an account with admin on the repo
#   infra/release/environments.sh --reviewers alice,bob
#   infra/release/environments.sh --reviewers org/release-managers --wait 10
#   infra/release/environments.sh --show   # print what is configured now
#
# ## Why this is a script and not a paragraph in a runbook
#
# The production approval is the only thing standing between a tag and real
# users, and it lives in a web interface where a single click removes it with
# no diff, no review and no record in this repository. Writing it down as a
# command means the intended configuration is in version control, `--show`
# tells anybody whether reality still matches, and re-running it puts the gate
# back.
#
# It is NOT run by CI. A workflow that could grant itself its own approvers is
# not an approval gate, so this needs a human with admin rights, deliberately.
#
# ## What it configures
#
#   staging   no reviewers, no wait. That is what staging is for.
#   prod      required reviewers, a wait timer, self-review prevented, and a
#             deployment policy that admits tags only.
#
# The tag-only policy matters more than it looks: without it, anybody able to
# run a `workflow_dispatch` on a branch could produce a production deployment
# of code that never had a tag, and therefore never had a release.

source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

REVIEWERS=''
WAIT_MINUTES=5
SHOW_ONLY=0
REPO="${GITHUB_REPOSITORY-}"

while (($#)); do
  case "$1" in
    --reviewers)
      REVIEWERS="${2-}"
      shift 2
      ;;
    --wait)
      WAIT_MINUTES="${2-}"
      shift 2
      ;;
    --repo)
      REPO="${2-}"
      shift 2
      ;;
    --show)
      SHOW_ONLY=1
      shift
      ;;
    *) die "unknown argument: $1" ;;
  esac
done

require_cmd gh jq

if [[ -z $REPO ]]; then
  REPO="$(gh repo view --json nameWithOwner -q .nameWithOwner)" ||
    die 'not in a GitHub repository and no --repo given.'
fi
readonly REPO

show() {
  local environment
  for environment in staging prod; do
    log "$environment"
    gh api "repos/${REPO}/environments/${environment}" 2>/dev/null |
      jq -r '
        "  wait_timer: \(([.protection_rules[]? | select(.type == "wait_timer") | .wait_timer] | first) // 0) min",
        "  reviewers: \(([.protection_rules[]? | select(.type == "required_reviewers") | .reviewers[]?.reviewer.login // .reviewers[]?.reviewer.slug] | join(", ")) // "none")",
        "  branch policy: \(.deployment_branch_policy // "any ref")"' ||
      warn "  not configured"
  done
  gh api "repos/${REPO}/environments/prod/deployment-branch-policies" 2>/dev/null |
    jq -r '"  prod refs allowed: " + ([.branch_policies[]? | "\(.name) (\(.type))"] | join(", "))' ||
    true
}

if ((SHOW_ONLY)); then
  show
  exit 0
fi

# ---------------------------------------------------------------------------
# staging
# ---------------------------------------------------------------------------

log 'staging: no reviewers, no wait'
gh api --method PUT "repos/${REPO}/environments/staging" \
  --input - >/dev/null <<'JSON'
{"wait_timer": 0, "reviewers": [], "deployment_branch_policy": null}
JSON

# ---------------------------------------------------------------------------
# prod
# ---------------------------------------------------------------------------

[[ -n $REVIEWERS ]] ||
  die 'production needs at least one reviewer: --reviewers <user|org/team>[,…].
An environment with no reviewer is an environment with no approval gate, and
this script will not create one.'

reviewers='[]'
IFS=',' read -ra entries <<<"$REVIEWERS"
for entry in "${entries[@]}"; do
  entry="${entry// /}"
  [[ -n $entry ]] || continue
  if [[ $entry == */* ]]; then
    # `org/team-slug` — a team is the better answer for production: it survives
    # one person leaving, which a list of usernames does not.
    id="$(gh api "orgs/${entry%%/*}/teams/${entry##*/}" -q .id)" ||
      die "no such team: ${entry}"
    reviewers="$(jq -c --argjson id "$id" '. + [{type: "Team", id: $id}]' <<<"$reviewers")"
  else
    id="$(gh api "users/${entry}" -q .id)" || die "no such user: ${entry}"
    reviewers="$(jq -c --argjson id "$id" '. + [{type: "User", id: $id}]' <<<"$reviewers")"
  fi
done

log "prod: ${WAIT_MINUTES} minute wait, reviewers ${REVIEWERS}, self-review prevented"
jq -nc \
  --argjson wait "$WAIT_MINUTES" \
  --argjson reviewers "$reviewers" \
  '{wait_timer: $wait,
    reviewers: $reviewers,
    # The person who pushed the tag is not a second pair of eyes.
    prevent_self_review: true,
    # `custom_branch_policies` is what lets the tag rule below exist at all.
    deployment_branch_policy: {protected_branches: false, custom_branch_policies: true}}' |
  gh api --method PUT "repos/${REPO}/environments/prod" --input - >/dev/null

# Tags only, and only release tags. A `workflow_dispatch` from a branch cannot
# produce a production deployment.
existing="$(gh api "repos/${REPO}/environments/prod/deployment-branch-policies" -q '.branch_policies[].name' 2>/dev/null || printf '')"
if ! grep -qx 'v\*' <<<"$existing"; then
  gh api --method POST "repos/${REPO}/environments/prod/deployment-branch-policies" \
    -f 'name=v*' -f 'type=tag' >/dev/null
  log 'prod: added the tag policy `v*`'
fi

printf '\n'
show
