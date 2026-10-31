#!/usr/bin/env bash
# The GitHub Environment `deploy.yml` deploys into, as a script.
#
#   gh auth login                         # an account with admin on the repo
#   infra/release/environments.sh         # configure `prod`
#   infra/release/environments.sh --show  # print what is configured now
#
# ## What it configures (owner ruling 2026-10-31, ADR-174 superseded)
#
#   prod   NO required reviewer and NO wait timer: a `v*` tag deploys at once,
#          and deploy.sh's smoke suite with its automatic rollback is the one
#          gate. What stays is the deployment policy that admits release tags
#          only, so a `workflow_dispatch` from a branch can never produce a
#          production deployment of code that never had a tag.
#
# The environment itself stays because the cluster's OIDC trust names it: the
# token's `sub` claim ends `:environment:prod` (ADR-046). Staging is no longer a
# stage of `deploy.yml`; `--show` still prints it if it exists.
#
# It is NOT run by CI. A workflow that could rewrite its own environment is a
# workflow that could rewrite its own tag policy.

source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

SHOW_ONLY=0
REPO="${GITHUB_REPOSITORY-}"

while (($#)); do
  case "$1" in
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
        "  self-review prevented: \(([.protection_rules[]? | select(.type == "required_reviewers") | .prevent_self_review] | first) | if . == null then "n/a" else tostring end)",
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
# prod
# ---------------------------------------------------------------------------

log 'prod: no reviewers, no wait, release tags only'
# An empty `reviewers` list is what removes the required-reviewers rule;
# `custom_branch_policies` is what lets the tag rule below exist at all.
gh api --method PUT "repos/${REPO}/environments/prod" --input - >/dev/null <<'JSON'
{"wait_timer": 0, "reviewers": [], "deployment_branch_policy": {"protected_branches": false, "custom_branch_policies": true}}
JSON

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
