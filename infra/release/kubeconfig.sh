#!/usr/bin/env bash
# A kubeconfig for one environment, from the GitHub OIDC token — and nothing
# else.
#
#   infra/release/kubeconfig.sh staging
#
# ## Why there is no kubeconfig in a secret
#
# The obvious way to let a workflow reach a cluster is a ServiceAccount token
# in a repository secret. It works on the first day and then sits there: it
# does not expire, nothing rotates it, everyone with write access to the
# repository can exfiltrate it through a workflow change, and it is valid from
# anywhere on the internet for as long as the ServiceAccount exists.
#
# A GitHub OIDC token is minted for THIS run, expires in minutes, and carries a
# subject the cluster can be picky about: `repo:<owner>/<repo>:environment:prod`
# is issued only to a job that named the `prod` environment — which is the job
# a required reviewer had to approve. So the approval gate is not merely a
# button in a web interface; it is the thing that decides which identity the
# cluster will accept. ADR-046 §2.
#
# ## What has to exist on the other side
#
#   · the API server started with an `AuthenticationConfiguration` trusting
#     `https://token.actions.githubusercontent.com` for this audience —
#     `infra/k8s/bootstrap/07-ci-access.sh` writes and installs it;
#   · a Role and RoleBinding for each environment's subject, which the same
#     script applies (`manifests/40-ci-access.yaml`);
#   · a path from the runner to port 6443: on the EC2 host (ADR-178) the
#     security group `jeiger-prod-host` opens it to the world, defended by the
#     authenticator and RBAC above rather than by addresses (ADR-046 §3).
#
# ## The three repository variables
#
#   KUBE_API_SERVER      https://k8s.jeiger.com:6443
#   KUBE_API_SERVERS     optional (TASK-232): several, space-separated, tried in
#                        order, e.g. `https://k8s.jeiger.com:6443` then the
#                        Elastic IP (the certificate names both). The first that reads the
#                        environment within API_PROBE_TIMEOUT is the one the
#                        release uses. Unset, KUBE_API_SERVER alone is tried.
#   KUBE_CA_CERT         the cluster CA, base64-encoded. A PUBLIC certificate:
#                        it is a variable rather than a secret on purpose, so
#                        nobody is tempted to treat the pair as credentials.
#   KUBE_OIDC_AUDIENCE   what the cluster expects in `aud`. Not `sts.…` or any
#                        other default — a token minted for one cluster must not
#                        be replayable at another.
#
# Nothing here is a secret, which is the point: there is no material to leak.

source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

readonly ENVIRONMENT="${1-}"
require_environment "$ENVIRONMENT"
require_cmd kubectl curl jq

[[ -n ${ACTIONS_ID_TOKEN_REQUEST_URL-} && -n ${ACTIONS_ID_TOKEN_REQUEST_TOKEN-} ]] ||
  die 'no OIDC token endpoint in the environment. A job that needs cluster access must
declare `permissions: { id-token: write }`.'

for name in KUBE_CA_CERT KUBE_OIDC_AUDIENCE; do
  [[ -n ${!name-} ]] || die "the repository variable ${name} is not set. See docs/RELEASE.md
— One-time setup."
done

# TASK-232. On 2026-11-09 the one server behind KUBE_API_SERVER (jeiger-1) was
# half-dead: it took the connection and never answered, so the release failed
# here while two healthy servers sat beside it. Each candidate now gets
# API_PROBE_TIMEOUT to prove it can read the environment, and the first that
# does is the one written into the kubeconfig.
read -r -a servers <<<"${KUBE_API_SERVERS:-${KUBE_API_SERVER-}}"
((${#servers[@]})) || die 'neither KUBE_API_SERVERS nor KUBE_API_SERVER is set. See docs/RELEASE.md
— One-time setup.'
readonly API_PROBE_TIMEOUT="${API_PROBE_TIMEOUT:-20s}"

# The credential is NOT a token written into this file. A GitHub OIDC token
# lives minutes and a `helm upgrade --wait` can outlive it: v0.6.0-rc.3's
# cleanup failed "the server has asked for the client to provide credentials"
# about 8.5 minutes in. The kubeconfig names oidc-credential.sh as an exec
# plugin instead, and client-go asks it for a fresh token whenever the last
# one is about to expire. Run once here so a broken endpoint fails this step.
plugin="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/oidc-credential.sh"
log "checking the OIDC credential plugin for audience ${KUBE_OIDC_AUDIENCE}"
bash "$plugin" "$KUBE_OIDC_AUDIENCE" | jq -e '.status.token | length > 0' >/dev/null ||
  die 'oidc-credential.sh returned no token (its own message is above).'

kubedir="${HOME}/.kube"
config="${kubedir}/config-${ENVIRONMENT}"
mkdir -p "$kubedir"
# Created empty and locked down BEFORE anything is written into it: a file that
# is world-readable for the instant between creation and `chmod` is a file that
# was world-readable.
: >"$config"
chmod 600 "$config"

ca="${kubedir}/ca-${ENVIRONMENT}.crt"
printf '%s' "$KUBE_CA_CERT" | base64 -d >"$ca" 2>/dev/null ||
  die 'KUBE_CA_CERT is not valid base64. `base64 -w0 < ca.crt` is what it should hold.'
grep -q 'BEGIN CERTIFICATE' "$ca" || die 'KUBE_CA_CERT does not decode to a PEM certificate.'

write_config() {
  local server=$1
  cat >"$config" <<YAML
apiVersion: v1
kind: Config
clusters:
  - name: jeiger
    cluster:
      server: ${server}
      certificate-authority: ${ca}
contexts:
  - name: ${ENVIRONMENT}
    context:
      cluster: jeiger
      namespace: ${ENVIRONMENT}
      user: github-actions
current-context: ${ENVIRONMENT}
users:
  - name: github-actions
    user:
      exec:
        apiVersion: client.authentication.k8s.io/v1
        command: bash
        args:
          - ${plugin}
          - ${KUBE_OIDC_AUDIENCE}
        interactiveMode: Never
        provideClusterInfo: false
YAML
}

export KUBECONFIG="$config"
[[ -n ${GITHUB_ENV-} ]] && printf 'KUBECONFIG=%s\n' "$config" >>"$GITHUB_ENV"

# Prove the identity now rather than three minutes into a `helm upgrade`, on each
# candidate in turn. Every one failing is one of three things: the cluster does
# not trust the issuer, the subject has no binding, or 6443 is not reachable from
# this runner. One failing among several is a sick server, and is skipped.
chosen=''
for server in "${servers[@]}"; do
  write_config "$server"
  log "checking ${server}"
  if kubectl --request-timeout="$API_PROBE_TIMEOUT" get namespace "$ENVIRONMENT" >/dev/null; then
    chosen=$server
    break
  fi
  warn "${server} did not read namespace ${ENVIRONMENT} within ${API_PROBE_TIMEOUT}; trying the next"
done

[[ -n $chosen ]] ||
  die "authenticated, but no server read namespace ${ENVIRONMENT} (tried: ${servers[*]}).
If every one refused, the RoleBinding for this environment's subject is missing
(infra/k8s/bootstrap/manifests/40-ci-access.yaml) or the API server does not trust
this issuer (07-ci-access.sh); if they timed out, the servers are down or 6443 is
closed to this runner."

log 'the identity the cluster sees'
kubectl auth whoami 2>/dev/null ||
  warn 'kubectl auth whoami is unavailable (the SelfSubjectReview API is off)'

log "kubeconfig ready for ${ENVIRONMENT} on ${chosen}"
