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
#   · a path from the runner to port 6443, which on a Contabo VPS means UFW
#     opened to GitHub's published egress ranges — the same script prints them.
#
# ## The three repository variables
#
#   KUBE_API_SERVER      https://k8s.jeiger.com:6443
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

for name in KUBE_API_SERVER KUBE_CA_CERT KUBE_OIDC_AUDIENCE; do
  [[ -n ${!name-} ]] || die "the repository variable ${name} is not set. See docs/RELEASE.md
— One-time setup."
done

log "requesting an OIDC token for audience ${KUBE_OIDC_AUDIENCE}"
token="$(curl -sS --max-time 20 \
  -H "Authorization: bearer ${ACTIONS_ID_TOKEN_REQUEST_TOKEN}" \
  "${ACTIONS_ID_TOKEN_REQUEST_URL}&audience=${KUBE_OIDC_AUDIENCE}" | jq -r '.value // empty')"
[[ -n $token ]] || die 'the OIDC token endpoint returned nothing.'

# Belt and braces: the token is short-lived and never printed, but a `set -x`
# added to a step while debugging would otherwise put it in the log verbatim.
[[ -n ${GITHUB_ACTIONS-} ]] && printf '::add-mask::%s\n' "$token"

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

cat >"$config" <<YAML
apiVersion: v1
kind: Config
clusters:
  - name: jeiger
    cluster:
      server: ${KUBE_API_SERVER}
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
      token: ${token}
YAML

export KUBECONFIG="$config"
[[ -n ${GITHUB_ENV-} ]] && printf 'KUBECONFIG=%s\n' "$config" >>"$GITHUB_ENV"

# Prove the identity now rather than three minutes into a `helm upgrade`. A
# failure here is one of exactly three things and the message says which:
# the cluster does not trust the issuer, the subject has no binding, or 6443 is
# not reachable from this runner.
log 'checking the identity the cluster sees'
if ! kubectl auth whoami -o json >/dev/null 2>&1; then
  warn 'kubectl auth whoami is unavailable (the SelfSubjectReview API is off); falling back'
fi
kubectl auth whoami 2>/dev/null || true

kubectl get namespace "$ENVIRONMENT" >/dev/null ||
  die "authenticated, but cannot read namespace ${ENVIRONMENT}. Either the RoleBinding for
this environment's subject is missing (infra/k8s/bootstrap/manifests/40-ci-access.yaml)
or the API server does not trust this issuer (07-ci-access.sh)."

log "kubeconfig ready for ${ENVIRONMENT}"
