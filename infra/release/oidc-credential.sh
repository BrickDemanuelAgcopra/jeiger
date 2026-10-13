#!/usr/bin/env bash
# The kubeconfig's credential: a FRESH GitHub OIDC token every time client-go
# asks — kubectl and Helm run this as an exec credential plugin.
#
#   infra/release/oidc-credential.sh <audience>
#
# ## Why not the token itself, written into the kubeconfig
#
# That is what kubeconfig.sh did until v0.6.0-rc.3, and a GitHub OIDC token
# lives minutes. The rc.3 staging install failed its migration, and Helm's
# cleanup then failed too — "the server has asked for the client to provide
# credentials" — because the one token had expired about 8.5 minutes into a
# `helm upgrade --timeout 15m`. The same expiry would have stopped production's
# rollback, which is the step that must not fail.
#
# An exec plugin is client-go's own answer: it prints an `ExecCredential` with
# an `expirationTimestamp`, client-go caches it until then and runs the plugin
# again for the next request. A Helm wait of any length therefore always holds
# a live token, and every token is still minted for this run, this job and
# this environment's subject — ADR-046 §2 is unchanged.
#
# ## Contract
#
# stdout is the ExecCredential JSON and NOTHING else; client-go parses it.
# Diagnostics go to stderr. The token is never printed anywhere else.
#
# The expiry handed to client-go is the token's own `exp` less SKEW_SECONDS, so
# a token is replaced before the API server can see it expired — clocks on a
# runner and a VPS are close, not equal.

set -euo pipefail

readonly AUDIENCE="${1-}"
readonly SKEW_SECONDS=60

fail() {
  printf 'oidc-credential: %s\n' "$*" >&2
  exit 1
}

[[ -n $AUDIENCE ]] || fail 'usage: oidc-credential.sh <audience>'
[[ -n ${ACTIONS_ID_TOKEN_REQUEST_URL-} && -n ${ACTIONS_ID_TOKEN_REQUEST_TOKEN-} ]] ||
  fail 'no OIDC token endpoint in the environment; the job needs `permissions: { id-token: write }`.'
command -v curl >/dev/null || fail 'curl is not installed.'
command -v jq >/dev/null || fail 'jq is not installed.'

token="$(curl -sS --fail --max-time 20 \
  -H "Authorization: bearer ${ACTIONS_ID_TOKEN_REQUEST_TOKEN}" \
  "${ACTIONS_ID_TOKEN_REQUEST_URL}&audience=${AUDIENCE}" | jq -r '.value // empty' | tr -d '\r')"
[[ -n $token ]] || fail 'the OIDC token endpoint returned no token.'

# The payload is base64url without padding; jq's @base64d wants the standard
# alphabet and whole quads.
exp="$(jq -rn --arg t "$token" '
  $t | split(".")[1] | gsub("-"; "+") | gsub("_"; "/")
  | (. + "===")[0:((length + 3) / 4 | floor) * 4]
  | @base64d | fromjson | .exp // empty' 2>/dev/null | tr -d '\r')" ||
  fail 'the token is not a JWT.'
[[ $exp =~ ^[0-9]+$ ]] || fail 'the token carries no numeric exp claim.'

jq -cn --arg token "$token" --argjson until "$((exp - SKEW_SECONDS))" '{
  apiVersion: "client.authentication.k8s.io/v1",
  kind: "ExecCredential",
  status: { token: $token, expirationTimestamp: ($until | todate) }
}'
