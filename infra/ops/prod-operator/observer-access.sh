#!/usr/bin/env bash
# The production operator's read-only view of the cluster (ADR-174, TASK-108e).
#
#   scp -r infra/ops/prod-operator jeiger-1:~/prod-operator
#   ssh jeiger-1 'sudo ~/prod-operator/observer-access.sh'            # RBAC + kubeconfig
#   ssh jeiger-1 'sudo ~/prod-operator/observer-access.sh --verify'   # the can-i matrix
#   ssh jeiger-1 'sudo ~/prod-operator/observer-access.sh --rotate'   # revoke, then re-mint
#
# Run AFTER setup-host.sh (the account exists) and bootstrap 03 (the `prod` and
# `staging` namespaces exist), on a k3s server node, as the admin user with sudo.
# Each step checks its end state first, so a second run changes nothing.
#
# What it leaves:
#   observer-rbac.yaml applied    ServiceAccount kube-system/jeiger-observer and a
#                                 read-only Role + RoleBinding in prod and staging.
#   ~claude-ops/.kube/config      0600, owned by claude-ops: the API server on
#                                 127.0.0.1, the cluster CA, a bound token for
#                                 that ServiceAccount, default namespace `prod`.
#
# ---------------------------------------------------------------------------
# The token
# ---------------------------------------------------------------------------
#
# A bound ServiceAccount token (`kubectl create token`), not a client
# certificate: a certificate signed by the k3s client CA cannot be revoked
# before it expires, and a bound token is revoked by deleting its
# ServiceAccount — which is what `--rotate` does before it mints a new one.
# It lives OBSERVER_TOKEN_DURATION (90 days by default, the same as the
# operator's GitHub token, so the owner renews both on one day). A run with
# fewer than OBSERVER_RENEW_DAYS left re-mints it; a run with more skips.
#
# The kubeconfig is readable by claude-ops, so the operator can read the token.
# That is fine: the token can only do what the Role allows, and that is to read.

set -euo pipefail
umask 077

readonly OPERATOR="${OPERATOR_USER:-claude-ops}"
readonly SA_NAMESPACE='kube-system'
readonly SA_NAME='jeiger-observer'
readonly NAMESPACES=(prod staging)
readonly TOKEN_DURATION="${OBSERVER_TOKEN_DURATION:-2160h}"
readonly RENEW_DAYS="${OBSERVER_RENEW_DAYS:-14}"
readonly SERVER_CA='/var/lib/rancher/k3s/server/tls/server-ca.crt'
readonly API_SERVER="${OBSERVER_API_SERVER:-https://127.0.0.1:6443}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
readonly HERE

C_GREEN=$'\e[32m' C_YELLOW=$'\e[33m' C_RED=$'\e[31m' C_DIM=$'\e[2m' C_OFF=$'\e[0m'
[[ -t 1 ]] || C_GREEN='' C_YELLOW='' C_RED='' C_DIM='' C_OFF=''
log() { printf '%s==>%s %s\n' "$C_GREEN" "$C_OFF" "$*"; }
skip() { printf '%s -- %s%s\n' "$C_DIM" "$*" "$C_OFF"; }
warn() { printf '%swarn:%s %s\n' "$C_YELLOW" "$C_OFF" "$*" >&2; }
die() {
  printf '%serror:%s %s\n' "$C_RED" "$C_OFF" "$*" >&2
  exit 1
}

MODE=apply
case "${1-}" in
  '') ;;
  --verify) MODE=verify ;;
  --rotate) MODE=rotate ;;
  *) die "unknown argument: $1" ;;
esac

[[ $EUID -eq 0 ]] || die 'run with sudo: it reads the k3s admin kubeconfig and writes into another home.'
id -u "$OPERATOR" >/dev/null 2>&1 || die "user ${OPERATOR} does not exist: run setup-host.sh first."
command -v kubectl >/dev/null || die 'kubectl is not on PATH: this must run on a k3s server node.'
command -v jq >/dev/null || die 'jq is not on PATH: run setup-host.sh first.'

OPERATOR_HOME="$(getent passwd "$OPERATOR" | cut -d: -f6)"
readonly OPERATOR_HOME
readonly KUBECONFIG_OUT="${OPERATOR_HOME}/.kube/config"

# Every admin call names the k3s kubeconfig: under sudo, KUBECONFIG is not
# inherited, and kubectl's default is root's ~/.kube/config, which k3s never
# writes (the same trap infra/k8s/bootstrap/lib/common.sh documents).
admin() { kubectl --kubeconfig /etc/rancher/k3s/k3s.yaml "$@"; }
# And every check runs as the operator, with the operator's own file — the
# question is what THAT file can do, not what a SubjectAccessReview says a
# name could do.
as_operator() { sudo -u "$OPERATOR" -H kubectl --kubeconfig "$KUBECONFIG_OUT" "$@"; }

# token_exp <kubeconfig> — the token's `exp` claim, or empty.
token_exp() {
  local token payload
  token="$(kubectl --kubeconfig "$1" config view --raw -o 'jsonpath={.users[0].user.token}' 2>/dev/null)" || return 0
  [[ -n $token ]] || return 0
  payload="$(cut -d. -f2 <<<"$token" | tr '_-' '/+')"
  while ((${#payload} % 4)); do payload+='='; done
  base64 -d <<<"$payload" 2>/dev/null | jq -r '.exp // empty'
}

# ---------------------------------------------------------------------------
# --verify — what the operator's kubeconfig can actually do
# ---------------------------------------------------------------------------

verify() {
  local failures=0
  [[ -f $KUBECONFIG_OUT ]] || die "${KUBECONFIG_OUT} does not exist: run without --verify first."

  check() { # check <yes|no> <namespace> <verb> <resource> [--subresource=…]
    local expect="$1" ns="$2" verb="$3" resource="$4" sub="${5-}" got
    got="$(as_operator auth can-i "$verb" "$resource" ${sub:+"$sub"} -n "$ns" 2>/dev/null || true)"
    got="${got//[$'\r\n']/}"
    if [[ $got == "$expect" ]]; then
      printf '  %sPASS%s  %-8s %-6s %-40s -> %s\n' "$C_GREEN" "$C_OFF" "$ns" "$verb" "${resource}${sub:+ ${sub#--subresource=}}" "$got"
    else
      printf '  %sFAIL%s  %-8s %-6s %-40s -> %s (expected %s)\n' "$C_RED" "$C_OFF" "$ns" "$verb" "${resource}${sub:+ ${sub#--subresource=}}" "${got:-?}" "$expect"
      failures=$((failures + 1))
    fi
  }

  local file_state
  file_state="$(stat -c '%U:%G %a' "$KUBECONFIG_OUT")"
  if [[ $file_state == "${OPERATOR}:${OPERATOR} 600" ]]; then
    printf '  %sPASS%s  kubeconfig %s\n' "$C_GREEN" "$C_OFF" "$file_state"
  else
    printf '  %sFAIL%s  kubeconfig %s (expected %s:%s 600)\n' "$C_RED" "$C_OFF" "$file_state" "$OPERATOR" "$OPERATOR"
    failures=$((failures + 1))
  fi

  local who
  who="$(as_operator auth whoami -o 'jsonpath={.status.userInfo.username}' 2>/dev/null || true)"
  if [[ $who == "system:serviceaccount:${SA_NAMESPACE}:${SA_NAME}" ]]; then
    printf '  %sPASS%s  whoami %s\n' "$C_GREEN" "$C_OFF" "$who"
  else
    printf '  %sFAIL%s  whoami %s (expected system:serviceaccount:%s:%s)\n' "$C_RED" "$C_OFF" "${who:-?}" "$SA_NAMESPACE" "$SA_NAME"
    failures=$((failures + 1))
  fi

  local exp
  exp="$(token_exp "$KUBECONFIG_OUT")"
  if [[ -n $exp ]] && ((exp > $(date +%s))); then
    printf '  %sPASS%s  token expires %s\n' "$C_GREEN" "$C_OFF" "$(date -u -d "@${exp}" '+%Y-%m-%dT%H:%MZ')"
  else
    printf '  %sFAIL%s  token expiry unreadable or past\n' "$C_RED" "$C_OFF"
    failures=$((failures + 1))
  fi

  local ns
  for ns in "${NAMESPACES[@]}"; do
    log "what the operator may read in ${ns}"
    check yes "$ns" list pods
    check yes "$ns" watch pods
    check yes "$ns" get pods --subresource=log
    check yes "$ns" list events
    check yes "$ns" list events.events.k8s.io
    check yes "$ns" list deployments.apps
    check yes "$ns" list replicasets.apps
    check yes "$ns" list statefulsets.apps
    check yes "$ns" list jobs.batch
    check yes "$ns" list cronjobs.batch
    check yes "$ns" list horizontalpodautoscalers.autoscaling
    check yes "$ns" list poddisruptionbudgets.policy
    check yes "$ns" list ingresses.networking.k8s.io
    check yes "$ns" list scaledobjects.keda.sh
    check yes "$ns" list pods.metrics.k8s.io
    check yes "$ns" list services

    log "and what it may not, in ${ns}"
    check no "$ns" get secrets
    check no "$ns" list secrets
    check no "$ns" get configmaps
    check no "$ns" create pods --subresource=exec
    check no "$ns" create pods --subresource=attach
    check no "$ns" create pods --subresource=portforward
    check no "$ns" create pods
    check no "$ns" delete pods
    check no "$ns" patch deployments.apps
    check no "$ns" update deployments.apps --subresource=scale
    check no "$ns" create jobs.batch
    check no "$ns" create serviceaccounts --subresource=token
    check no "$ns" create roles.rbac.authorization.k8s.io
    check no "$ns" create rolebindings.rbac.authorization.k8s.io
  done

  log 'and nothing outside prod and staging'
  check no prod-data list pods
  check no prod-data get secrets
  check no staging-data list pods
  check no kube-system list pods
  check no kube-system get secrets
  check no default list pods
  check no prod list nodes
  check no prod list namespaces
  check no prod impersonate users
  check no prod impersonate serviceaccounts
  check no prod create certificatesigningrequests.certificates.k8s.io

  # A real request, not only the authoriser's answer: the file reaches the
  # API server and the CA in it verifies the serving certificate.
  local n
  if n="$(as_operator get pods -n prod -o name 2>&1)"; then
    printf '  %sPASS%s  live read: kubectl get pods -n prod (%s pod(s))\n' "$C_GREEN" "$C_OFF" "$(grep -c . <<<"$n" || true)"
  else
    printf '  %sFAIL%s  live read: %s\n' "$C_RED" "$C_OFF" "$n"
    failures=$((failures + 1))
  fi

  if ((failures)); then
    die "${failures} check(s) did not match."
  fi
  log 'OK — every check matched'
}

if [[ $MODE == verify ]]; then
  verify
  exit 0
fi

[[ -f $HERE/observer-rbac.yaml ]] || die "observer-rbac.yaml must sit beside this script (${HERE})."
[[ -r $SERVER_CA ]] || die "${SERVER_CA} is not readable: this must run on a k3s SERVER node."
for ns in "${NAMESPACES[@]}"; do
  admin get namespace "$ns" >/dev/null 2>&1 || die "namespace ${ns} does not exist: run bootstrap 03 first."
done

# ---------------------------------------------------------------------------
# 1. RBAC
# ---------------------------------------------------------------------------

if [[ $MODE == rotate ]]; then
  # Deleting the ServiceAccount is what revokes every token minted for it: a
  # bound token names the account's UID, and the new account has another.
  log "revoking: deleting ${SA_NAMESPACE}/${SA_NAME}"
  admin -n "$SA_NAMESPACE" delete serviceaccount "$SA_NAME" --ignore-not-found --wait=true
  rm -f "$KUBECONFIG_OUT"
fi

log 'applying observer-rbac.yaml'
admin apply -f "$HERE/observer-rbac.yaml"

# ---------------------------------------------------------------------------
# 2. The kubeconfig
# ---------------------------------------------------------------------------

log "${KUBECONFIG_OUT}"
renew=1
if [[ -f $KUBECONFIG_OUT ]]; then
  exp="$(token_exp "$KUBECONFIG_OUT")"
  if [[ -n $exp ]] && ((exp - $(date +%s) > RENEW_DAYS * 86400)) &&
    as_operator auth whoami >/dev/null 2>&1; then
    renew=0
    skip "token valid until $(date -u -d "@${exp}" '+%Y-%m-%d'), more than ${RENEW_DAYS} days: kept"
  fi
fi

if ((renew)); then
  token="$(admin -n "$SA_NAMESPACE" create token "$SA_NAME" --duration "$TOKEN_DURATION")"
  [[ -n $token ]] || die 'kubectl create token returned nothing.'
  install -d -m 0700 -o "$OPERATOR" -g "$OPERATOR" "${OPERATOR_HOME}/.kube"
  tmp="$(mktemp "${OPERATOR_HOME}/.kube/config.XXXXXX")"
  # The partial files hold the token: a run that dies between here and the
  # final `mv` must not leave them behind. After the `mv`, `$tmp` names
  # nothing and the trap removes nothing.
  trap 'rm -f "$tmp" "${tmp}.user" "${tmp}.merged"' EXIT
  # Written by kubectl itself, field by field, rather than from a heredoc: the
  # token never appears on a command line another user could read in `ps`
  # (`--token` would put it there), and the CA is embedded rather than linked
  # to a root-only path the operator could not open.
  kubectl --kubeconfig "$tmp" config set-cluster jeiger --server "$API_SERVER" \
    --certificate-authority "$SERVER_CA" --embed-certs=true >/dev/null
  printf 'apiVersion: v1\nkind: Config\nusers:\n- name: %s\n  user:\n    token: %s\n' "$SA_NAME" "$token" >"${tmp}.user"
  KUBECONFIG="${tmp}:${tmp}.user" kubectl config view --flatten >"${tmp}.merged"
  mv "${tmp}.merged" "$tmp"
  rm -f "${tmp}.user"
  kubectl --kubeconfig "$tmp" config set-context jeiger-observer --cluster jeiger \
    --user "$SA_NAME" --namespace prod >/dev/null
  kubectl --kubeconfig "$tmp" config use-context jeiger-observer >/dev/null
  chown "$OPERATOR:$OPERATOR" "$tmp"
  chmod 0600 "$tmp"
  mv "$tmp" "$KUBECONFIG_OUT"
  unset token
  exp="$(token_exp "$KUBECONFIG_OUT")"
  log "token minted, valid until $(date -u -d "@${exp}" '+%Y-%m-%dT%H:%MZ')"
  if ((exp - $(date +%s) < RENEW_DAYS * 86400)); then
    warn "the API server shortened the token below ${RENEW_DAYS} days (service-account-max-token-expiration?)."
  fi
fi

printf '\n'
verify
