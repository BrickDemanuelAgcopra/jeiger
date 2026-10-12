#!/usr/bin/env bash
# Let the release pipeline into the cluster, and no further (P39 · TASK-039).
#
# Usage:
#   CI_GITHUB_REPOSITORY=owner/repo ./07-ci-access.sh            # authn + RBAC
#   CI_GITHUB_REPOSITORY=owner/repo ./07-ci-access.sh --local    # k3s-in-Docker
#   ./07-ci-access.sh --verify                                   # the can-i matrix
#   ./07-ci-access.sh --rbac-only                                # skip the restart
#   CI_GITHUB_REPOSITORY=owner/repo ./07-ci-access.sh --authn-only
#       # replace the authenticator file in place, NO restart: the API server
#       # re-reads it while running; this node only, run it on each server
#
# Runs after 03 (namespaces exist) and 04 (KEDA's CRDs exist, so the ClusterRole
# can name `clustertriggerauthentications`). Re-running it is safe and says what
# it skipped, like every other script here.
#
# ---------------------------------------------------------------------------
# The two halves
# ---------------------------------------------------------------------------
#
#   **Authentication** — `manifests/41-authentication-config.yaml.tmpl`, which
#   the API server reads. It decides that a token is from GitHub, from THIS
#   repository, from THIS owner (by numeric id, because account names are
#   reusable), from `deploy.yml` and from a job that named an Environment. It
#   grants nothing.
#
#   **Authorisation** — `manifests/40-ci-access-*.yaml.tmpl`, one RoleBinding
#   per environment. The `prod` identity exists only for a job a required
#   reviewer approved, which is what makes the approval a real gate rather than
#   a button.
#
# ---------------------------------------------------------------------------
# Reaching port 6443 at all, and the decision behind it
# ---------------------------------------------------------------------------
#
# GitHub-hosted runners have no stable egress addresses. `api.github.com/meta`
# lists **6 980** CIDRs for `actions` and rewrites them regularly; that is not
# an allow-list, it is a moving target, and UFW would need a rule for each.
#
# So the Kubernetes API is reachable from the internet, deliberately, and is
# defended by what actually defends a public API endpoint — the same posture
# every managed Kubernetes public endpoint has:
#
#   · anonymous authentication off;
#   · the JWT authenticator above, which admits one repository's `deploy.yml`
#     and nothing else;
#   · RBAC that reaches one namespace's workloads;
#   · the API server patched on the k3s version `versions.env` pins.
#
# **This is a deliberate amendment to "VPS UFW: only 80/443 open"** and it is
# recorded in ADR-046 and in CLAUDE.md rather than left as a surprise in a
# firewall listing. The alternative that removes the exposure — a self-hosted
# runner inside the cluster, or a WireGuard path from the runner — is PRD §12's
# open question for P109, because both bring an operational surface of their
# own that an infrastructure prompt should not adopt untested.

set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"

LOCAL=0
VERIFY_ONLY=0
RBAC_ONLY=0
AUTHN_ONLY=0
for arg in "$@"; do
  case "$arg" in
    --local) LOCAL=1 ;;
    --verify) VERIFY_ONLY=1 ;;
    --rbac-only) RBAC_ONLY=1 ;;
    --authn-only) AUTHN_ONLY=1 ;;
    *) die "unknown argument: ${arg}" ;;
  esac
done

readonly ENVIRONMENTS=(staging prod)
readonly K3S_CONFIG_DROPIN='/etc/rancher/k3s/config.yaml.d/10-ci-access.yaml'
readonly AUTHN_PATH='/var/lib/rancher/k3s/server/authentication-config.yaml'
readonly RENDER_DIR="${BOOTSTRAP_DIR}/.rendered"
readonly LOCAL_CONTAINER="${JEIGER_K3S_CONTAINER:-jeiger-k3s}"

require_cmd kubectl

# ---------------------------------------------------------------------------
# --verify — what each identity may actually do
# ---------------------------------------------------------------------------

# A **SubjectAccessReview** asks the API server's authoriser exactly the
# question it will ask during a deploy, for a named user, without a token. It
# is the half of this script that CAN be executed without GitHub.
#
# Not `kubectl auth can-i --as=…`: that resolves `<resource>.<group>` through
# the discovery cache first, so a grant on a CRD that is not installed here —
# KEDA's `clustertriggerauthentications` — comes back "no" and looks like a
# missing rule rather than a missing CRD. A review posts the group and the
# resource verbatim and never consults discovery.
verify() {
  local repo="${CI_GITHUB_REPOSITORY-}" failures=0
  [[ -n $repo ]] || die 'CI_GITHUB_REPOSITORY is required for --verify too.'

  check() { # check <expect true|false> <user> <verb> <group> <resource> [namespace] [name]
    local expect="$1" user="$2" verb="$3" group="$4" resource="$5" namespace="${6-}" name="${7-}"
    local got where
    where="${namespace:-cluster-wide}${name:+/$name}"
    got="$(
      kube create -o 'jsonpath={.status.allowed}' -f - <<YAML 2>/dev/null || true
apiVersion: authorization.k8s.io/v1
kind: SubjectAccessReview
spec:
  user: ${user}
  resourceAttributes:
    namespace: ${namespace}
    verb: ${verb}
    group: ${group}
    resource: ${resource}
    name: ${name}
YAML
    )"
    got="${got//[$'\r\n']/}"
    if [[ $got == "$expect" ]]; then
      printf '  %sPASS%s  %-7s %-6s %-34s %-14s -> %s\n' "$C_GREEN" "$C_OFF" \
        "${user##*:environment:}" "$verb" "${group:+$group/}$resource" "$where" "$got"
    else
      printf '  %sFAIL%s  %-7s %-6s %-34s %-14s -> %s (expected %s)\n' "$C_RED" "$C_OFF" \
        "${user##*:environment:}" "$verb" "${group:+$group/}$resource" "$where" "${got:-?}" "$expect"
      failures=$((failures + 1))
    fi
  }

  # Both identities get the whole matrix. Until TASK-096b the production one was
  # checked three ways and the staging one eighteen, so a boundary drawn wrong
  # only for `prod` — the namespace that matters — would have passed.
  local env other id
  for env in staging prod; do
    other=prod
    [[ $env == prod ]] && other=staging
    id="github:repo:${repo}:environment:${env}"

    log "what the ${env} identity may do"
    check true "$id" create apps deployments "$env"
    check true "$id" create '' secrets "$env"
    check true "$id" create '' pods/portforward "$env"
    check true "$id" create keda.sh clustertriggerauthentications
    check true "$id" create rbac.authorization.k8s.io roles "${env}-data"
    # The two CA certificates the chart's store-CA hook reads, by NAME. Granting
    # them is what stops creating that hook's Role from being a privilege
    # escalation; granting one more would be a deployer that can read a database
    # password.
    check true "$id" get '' secrets "${env}-data" pg-jeiger-ca
    check true "$id" get '' secrets "${env}-data" opensearch-ca

    log 'and what it may not'
    # The namespace is the boundary. Everything below is a way the boundary could
    # have been drawn wrong, and each has been wrong somewhere.
    check false "$id" create apps deployments "$other"
    check false "$id" get '' secrets "$other"
    check false "$id" get '' secrets "${other}-data" pg-jeiger-ca
    check false "$id" get '' secrets "${env}-data"
    check false "$id" get '' secrets "${env}-data" pg-jeiger-superuser
    check false "$id" list '' secrets "${env}-data"
    check false "$id" list '' secrets
    check false "$id" get '' nodes
    check false "$id" create rbac.authorization.k8s.io clusterrolebindings
    check false "$id" delete '' namespaces
    # The stores are `infra/k8s/data`'s, upgraded on their own cadence. A release
    # that could restart a PostgreSQL cluster is a release nobody dares run.
    check false "$id" delete apps statefulsets "${env}-data"
    check false "$id" delete postgresql.cnpg.io clusters "${env}-data"
    check false "$id" create apps deployments "${env}-data"
  done

  if ((failures)); then
    die "${failures} authorisation check(s) did not match. Re-apply 40-ci-access."
  fi
  log 'every authorisation check matched'
}

if ((VERIFY_ONLY)); then
  verify
  exit 0
fi

# ---------------------------------------------------------------------------
# Inputs
# ---------------------------------------------------------------------------

require_env CI_GITHUB_REPOSITORY
[[ $CI_GITHUB_REPOSITORY == */* ]] || die 'CI_GITHUB_REPOSITORY must be owner/repo.'
readonly CI_GITHUB_OWNER="${CI_GITHUB_REPOSITORY%%/*}"
readonly CI_GITHUB_REPO="${CI_GITHUB_REPOSITORY#*/}"

# The owner's numeric id, which is what the authenticator actually pins. Looked
# up rather than configured, because a wrong number here fails closed in a way
# that is hard to read ("the repository owner id does not match") and a right
# one is two seconds of curl.
if [[ -z ${CI_GITHUB_OWNER_ID-} ]]; then
  require_cmd curl
  log "looking up the numeric id of the GitHub owner ${CI_GITHUB_OWNER}"
  CI_GITHUB_OWNER_ID="$(curl -sSf --max-time 20 "https://api.github.com/users/${CI_GITHUB_OWNER}" |
    sed -n 's/.*"id"[[:space:]]*:[[:space:]]*\([0-9][0-9]*\).*/\1/p' | head -1)"
fi
[[ ${CI_GITHUB_OWNER_ID-} =~ ^[0-9]+$ ]] ||
  die "could not resolve a numeric id for ${CI_GITHUB_OWNER}. Set CI_GITHUB_OWNER_ID."

# The repository's numeric id, pinned for the same reason (a repository deleted
# and re-created under the same name gets a new one). A private repository is
# invisible to an anonymous lookup: set CI_GITHUB_REPOSITORY_ID from
# `gh api repos/<owner>/<repo> -q .id`.
if [[ -z ${CI_GITHUB_REPOSITORY_ID-} ]]; then
  require_cmd curl
  log "looking up the numeric id of ${CI_GITHUB_REPOSITORY}"
  CI_GITHUB_REPOSITORY_ID="$(curl -sSf --max-time 20 "https://api.github.com/repos/${CI_GITHUB_REPOSITORY}" 2>/dev/null |
    sed -n 's/^  "id"[[:space:]]*:[[:space:]]*\([0-9][0-9]*\).*/\1/p' | head -1)" || true
fi
[[ ${CI_GITHUB_REPOSITORY_ID-} =~ ^[0-9]+$ ]] ||
  die "could not resolve a numeric id for ${CI_GITHUB_REPOSITORY} (a private repository is not
visible anonymously). Set CI_GITHUB_REPOSITORY_ID from: gh api repos/${CI_GITHUB_REPOSITORY} -q .id"

# What the workflow must ask for as `aud`, and what the cluster will accept.
# Not a popular default: a token minted for this cluster must not be usable at
# somebody else's.
KUBE_OIDC_AUDIENCE="${KUBE_OIDC_AUDIENCE:-jeiger-k8s}"

mkdir -p "$RENDER_DIR"
chmod 700 "$RENDER_DIR"

# render <template> <output> — only the placeholders the templates document.
# Deliberately not `envsubst`, for the reason 05-apply-issuers.sh gives: a
# manifest that silently absorbs $HOME or a stray $PATH is unreviewable.
render() {
  local template="$1" output="$2" environment="${3-}" body
  body="$(cat "$template")"
  body="${body//\$\{CI_GITHUB_REPOSITORY\}/${CI_GITHUB_REPOSITORY}}"
  body="${body//\$\{CI_GITHUB_OWNER_ID\}/${CI_GITHUB_OWNER_ID}}"
  body="${body//\$\{CI_GITHUB_REPOSITORY_ID\}/${CI_GITHUB_REPOSITORY_ID}}"
  body="${body//\$\{CI_GITHUB_OWNER\}/${CI_GITHUB_OWNER}}"
  body="${body//\$\{CI_GITHUB_REPO\}/${CI_GITHUB_REPO}}"
  body="${body//\$\{KUBE_OIDC_AUDIENCE\}/${KUBE_OIDC_AUDIENCE}}"
  body="${body//\$\{ENVIRONMENT\}/${environment}}"
  printf '%s\n' "$body" >"$output"
  chmod 600 "$output"
  if grep -q '\${' "$output"; then
    die "unsubstituted placeholder left in $(basename "$output"):
$(grep -n '\${' "$output")"
  fi
}

# ---------------------------------------------------------------------------
# Authorisation
# ---------------------------------------------------------------------------

if ((AUTHN_ONLY)); then
  # The API server re-reads --authentication-config while running ("the API
  # server re-reads the file afterwards", Kubernetes docs, Authenticating); the
  # file must be replaced atomically. No restart, no RBAC change — the usernames
  # the authenticator produces are the ones 40-ci-access already binds.
  ((LOCAL == 0)) || die '--authn-only is for a VPS server node.'
  require_root
  [[ -f $K3S_CONFIG_DROPIN ]] ||
    die "${K3S_CONFIG_DROPIN} is missing: this node never ran 07-ci-access.sh. Run it without --authn-only."
  authn="${RENDER_DIR}/41-authentication-config.yaml"
  render "${BOOTSTRAP_DIR}/manifests/41-authentication-config.yaml.tmpl" "$authn"
  # Observed on rancher/k3s:v1.36.4-k3s1 (TASK-096b): a good file raises
  # ..._automatic_reloads_total{status="success"} and changes
  # ..._last_config_info's hash; a bad one raises {status="failure"} and the
  # API server KEEPS the previous config and keeps serving.
  reloads() {
    kube get --raw /metrics 2>/dev/null |
      awk -v s="status=\"$1\"" '/^apiserver_authentication_config_controller_automatic_reloads_total/ && index($0, s) { n += $NF } END { print n + 0 }'
  }
  ok_before="$(reloads success)" bad_before="$(reloads failure)"
  # Counted BEFORE the swap, so a fast reload is not missed.
  install -o root -g root -m 0600 "$authn" "${AUTHN_PATH}.new"
  mv -f "${AUTHN_PATH}.new" "$AUTHN_PATH"
  log "replaced ${AUTHN_PATH}; waiting for the API server to reload it (about a minute)"
  for _ in $(seq 1 36); do
    sleep 5
    if (($(reloads failure) > bad_before)); then
      die "the API server REFUSED the new file and kept the previous one:
  journalctl -u k3s -n 200 | grep -i 'authentication configuration'"
    fi
    (($(reloads success) > ok_before)) && break
  done
  (($(reloads success) > ok_before)) ||
    die 'no reload within 3 minutes; the API server is still on the previous file.'
  log 'the API server reloaded the new authentication config'
  log 'done. Prove it with a real token: re-run the deploy job.'
  exit 0
fi

log 'rendering and applying the deployer RBAC'
rbac="${RENDER_DIR}/40-ci-access.yaml"
render "${BOOTSTRAP_DIR}/manifests/40-ci-access-cluster.yaml.tmpl" "$rbac"
for environment in "${ENVIRONMENTS[@]}"; do
  ns_part="${RENDER_DIR}/40-ci-access-${environment}.yaml"
  render "${BOOTSTRAP_DIR}/manifests/40-ci-access-namespace.yaml.tmpl" "$ns_part" "$environment"
  cat "$ns_part" >>"$rbac"
done
apply_manifest "$rbac"

# ---------------------------------------------------------------------------
# Authentication
# ---------------------------------------------------------------------------

authn="${RENDER_DIR}/41-authentication-config.yaml"
render "${BOOTSTRAP_DIR}/manifests/41-authentication-config.yaml.tmpl" "$authn"
log "rendered ${authn}"

if ((RBAC_ONLY)); then
  skip 'authentication config not installed (--rbac-only)'
elif ((LOCAL)); then
  require_cmd docker
  docker() { MSYS_NO_PATHCONV=1 command docker "$@"; }
  log "installing the authenticator into ${LOCAL_CONTAINER}"
  docker exec -i "$LOCAL_CONTAINER" sh -c "mkdir -p \$(dirname ${AUTHN_PATH}) && cat > ${AUTHN_PATH}" <"$authn"
  docker exec -i "$LOCAL_CONTAINER" sh -c "mkdir -p \$(dirname ${K3S_CONFIG_DROPIN}) && cat > ${K3S_CONFIG_DROPIN}" <<YAML
kube-apiserver-arg:
  - authentication-config=${AUTHN_PATH}
  - anonymous-auth=false
YAML
  log 'restarting the local k3s so the API server reads it'
  docker restart "$LOCAL_CONTAINER" >/dev/null
  # `kube get namespace` rather than `--raw /readyz`: Git Bash rewrites a
  # path-shaped argument before kubectl sees it, so `/readyz` arrives as
  # `C:/Program Files/Git/readyz` and the server answers NotFound on a
  # perfectly healthy cluster. Asking for a resource proves the same thing and
  # says nothing about the host's idea of paths.
  retry 60 5 -- kube get namespace kube-system >/dev/null 2>&1 ||
    die 'the API server did not come back. `docker logs '"$LOCAL_CONTAINER"'` will say why —
the usual cause is the authentication config, which the API server refuses to
START with rather than ignoring. To recover, empty the drop-in and restart:
  docker exec -i '"$LOCAL_CONTAINER"' sh -c "echo {} > '"$K3S_CONFIG_DROPIN"'"
  docker restart '"$LOCAL_CONTAINER"''
  log 'the API server accepted the authentication config and is serving again'
else
  # A VPS. Every SERVER node needs the file and the drop-in; agents do not run
  # an API server and need neither.
  require_root
  log "installing ${AUTHN_PATH}"
  install -o root -g root -m 0600 "$authn" "$AUTHN_PATH"
  mkdir -p "$(dirname "$K3S_CONFIG_DROPIN")"
  cat >"$K3S_CONFIG_DROPIN" <<YAML
# Written by infra/k8s/bootstrap/07-ci-access.sh. A config.yaml.d drop-in rather
# than an edit to the systemd unit, so re-running the k3s installer does not
# silently discard it.
kube-apiserver-arg:
  - authentication-config=${AUTHN_PATH}
  - anonymous-auth=false
YAML
  chmod 0600 "$K3S_CONFIG_DROPIN"
  log 'restarting k3s'
  systemctl restart k3s
  retry 60 5 -- kube get namespace kube-system >/dev/null 2>&1 ||
    die "the API server did not come back. \`journalctl -u k3s -n 100\` will say why —
the usual cause is the authentication config, which the API server refuses to
START with rather than ignoring. To recover: rm ${K3S_CONFIG_DROPIN} && systemctl restart k3s"

  log 'the API server accepted the authentication config and is serving again'

  if command -v ufw >/dev/null 2>&1; then
    # The rule that matters is the one from ANYWHERE. 01-harden-vps.sh already
    # allows 6443 from the private network for the other servers, so a bare
    # `grep 6443` matched that rule, skipped this one, and left GitHub's runners
    # with no route — on all three production nodes (TASK-108e).
    if ufw status | grep -qE '^6443/tcp[[:space:]]+ALLOW[[:space:]]+Anywhere([[:space:]]|$)'; then
      skip '6443 is already allowed from anywhere'
    else
      log 'opening 6443 — see the header for why this is not an allow-list'
      ufw allow 6443/tcp comment 'kubernetes api (github actions, OIDC only)'
    fi
  fi
fi

# ---------------------------------------------------------------------------
# What the repository needs
# ---------------------------------------------------------------------------

cat <<SUMMARY

$(printf '%s' "$C_GREEN")Cluster side done.$(printf '%s' "$C_OFF") Set these three REPOSITORY VARIABLES (not secrets —
none of them is one; making them secrets only hides them from review):

  KUBE_API_SERVER      https://<the name in --tls-san>:6443
  KUBE_OIDC_AUDIENCE   ${KUBE_OIDC_AUDIENCE}
  KUBE_CA_CERT         base64 of the cluster CA:
                         sudo base64 -w0 /var/lib/rancher/k3s/server/tls/server-ca.crt

Then:  gh variable set KUBE_OIDC_AUDIENCE --body '${KUBE_OIDC_AUDIENCE}'
       infra/release/environments.sh --reviewers <user-or-team>
       ./07-ci-access.sh --verify

docs/RELEASE.md — One-time setup — is the same list with the rest of it.
SUMMARY
