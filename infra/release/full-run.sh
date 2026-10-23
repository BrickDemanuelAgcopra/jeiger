#!/usr/bin/env bash
# Before a release: a green FULL CI run on exactly this commit (TASK-148).
#
#   infra/release/full-run.sh --sha <40-hex> [--repo owner/name]
#
# Called by deploy.yml's `release` job on a tag push, and by a human before
# they tag. Since TASK-148 a pull request skips WebKit and a push to `main`
# skips the API integration suite, so neither proves a commit whole; only a
# `schedule` (nightly) or `workflow_dispatch` run of ci.yml does, because the
# `changes` job schedules every suite, both engines and the integration shards
# for those two events and nothing less. So the question is narrow: is there a
# ci.yml run for this head SHA, from one of those two events, that concluded
# `success`?
#
# A redeploy by hand (deploy.yml's workflow_dispatch) does not ask: it re-runs
# a tag that passed this when it was pushed, and a rollback to a tag older than
# the gate must not be refused by it.
#
# Needs `gh` with a token that can read Actions (GH_TOKEN in the workflow, with
# `actions: read`).
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

sha='' repo="${GITHUB_REPOSITORY:-}"
while (($#)); do
  case "$1" in
  --sha)
    sha="${2-}"
    shift 2
    ;;
  --repo)
    repo="${2-}"
    shift 2
    ;;
  *) die "unknown argument: $1 (usage: full-run.sh --sha <commit> [--repo owner/name])" ;;
  esac
done
[[ $sha =~ ^[0-9a-f]{40}$ ]] || die "--sha must be a full 40-character commit SHA, not '${sha}'"
[[ $repo =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || die "--repo must be owner/name, not '${repo}'"
require_cmd gh

runs="$(gh api "repos/${repo}/actions/workflows/ci.yml/runs?head_sha=${sha}&per_page=100" \
  --jq '[.workflow_runs[] | {id, event, status, conclusion, html_url}]')" ||
  die "could not list ci.yml runs for ${sha:0:8} (does the token have actions: read?)"

green="$(jq -r '[.[] | select((.event == "schedule" or .event == "workflow_dispatch")
  and .conclusion == "success")][0].html_url // ""' <<<"$runs")"
if [[ -n $green ]]; then
  log "a green full CI run on ${sha:0:8}: ${green}"
  exit 0
fi

detail "ci.yml runs on ${sha:0:8}:"
jq -r '.[] | "  \(.event) \(.status)/\(.conclusion // "-") \(.html_url)"' <<<"$runs" >&2
die "no green full CI run (schedule or workflow_dispatch) on ${sha:0:8}.
A pull request run skips WebKit and a push run skips integration, so neither counts.
Run one on this commit and tag once it is green (docs/RELEASE.md, \"Before you tag\"):
  gh workflow run ci.yml --ref <a branch whose head is ${sha:0:8}>"
