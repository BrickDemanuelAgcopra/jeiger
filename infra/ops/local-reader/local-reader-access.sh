#!/usr/bin/env bash
# The local Claude's read-only view of the cluster (ADR-174, TASK-108z).
#
#   scp -r infra/ops/local-reader brick@jeiger-1:~/local-reader
#   ssh brick@jeiger-1 'sudo ~/local-reader/local-reader-access.sh'            # RBAC + kubeconfig
#   ssh brick@jeiger-1 'sudo ~/local-reader/local-reader-access.sh --verify'   # the can-i matrix
#   ssh brick@jeiger-1 'sudo ~/local-reader/local-reader-access.sh --rotate'   # revoke, then re-mint
#   scp brick@jeiger-1:~/jeiger-local-reader.config %USERPROFILE%\.kube\jeiger-local-reader.config
#
# Modelled on infra/ops/prod-operator/observer-access.sh: a bound token for a
# ServiceAccount (revoked by deleting the account, which --rotate does), minted
# for READER_TOKEN_DURATION (30 days by default: shorter than the observer's 90,
# because this file lives on a workstation and reaches the internet-facing API
# server; ADR-174 amendment 1), written by kubectl field by field so the token
# never appears on a command line. --verify prints the expiry; renew with
# --rotate by the 28th day.
#
# What it leaves:
#   local-reader-rbac.yaml applied, plus one RoleBinding of the read-only
#   ClusterRole in each namespace in NAMESPACES that exists. No port-forward:
#   the one to Prometheus was removed after the first install showed it runs
#   with --web.enable-lifecycle (POST /-/quit); a re-run deletes it if present.
#   ~<owner>/jeiger-local-reader.config   0600, owned by the sudo user: the
#   public API server (READER_API_SERVER), the cluster CA, the token.
#
# --verify answers every check with the new kubeconfig itself, pointed at
# 127.0.0.1 (the public name may resolve elsewhere from a node).

set -euo pipefail
umask 077

readonly SA_NAMESPACE='kube-system'
readonly SA_NAME='jeiger-local-reader'
readonly NAMESPACES=(prod staging prod-data staging-data observability observability-node kube-system)
readonly TOKEN_DURATION="${READER_TOKEN_DURATION:-720h}"
readonly SERVER_CA="${READER_SERVER_CA:-/var/lib/rancher/k3s/server/tls/server-ca.crt}"
readonly API_SERVER="${READER_API_SERVER:-https://k8s.jeiger.com:6443}"
readonly ADMIN_KUBECONFIG="${READER_ADMIN_KUBECONFIG:-/etc/rancher/k3s/k3s.yaml}"
readonly LOCAL_SERVER="${READER_LOCAL_SERVER:-https://127.0.0.1:6443}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
readonly HERE

log() { printf '==> %s\n' "$*"; }
die() {
  printf 'error: %s\n' "$*" >&2
  exit 1
}

MODE=apply
case "${1-}" in
  '') ;;
  --verify) MODE=verify ;;
  --rotate) MODE=rotate ;;
  *) die "unknown argument: $1" ;;
esac

[[ $EUID -eq 0 ]] || die 'run with sudo: it reads the k3s admin kubeconfig.'
command -v kubectl >/dev/null || die 'kubectl is not on PATH: this must run on a k3s server node.'
command -v jq >/dev/null || die 'jq is not on PATH: --verify reads the token expiry with it.'
OWNER="${SUDO_USER:-root}"
OWNER_HOME="$(getent passwd "$OWNER" | cut -d: -f6)"
readonly OWNER OWNER_HOME
readonly OUT="${OWNER_HOME}/jeiger-local-reader.config"

admin() { kubectl --kubeconfig "$ADMIN_KUBECONFIG" "$@"; }
reader() { kubectl --kubeconfig "$OUT" --server "$LOCAL_SERVER" "$@"; }

# token_exp <kubeconfig> — the token's `exp` claim, or empty (as observer-access.sh).
token_exp() {
  local token payload
  token="$(kubectl --kubeconfig "$1" config view --raw -o 'jsonpath={.users[0].user.token}' 2>/dev/null)" || return 0
  [[ -n $token ]] || return 0
  payload="$(cut -d. -f2 <<<"$token" | tr '_-' '/+')"
  while ((${#payload} % 4)); do payload+='='; done
  base64 -d <<<"$payload" 2>/dev/null | jq -r '.exp // empty'
}

verify() {
  local failures=0
  [[ -f $OUT ]] || die "${OUT} does not exist: run without --verify first."
  check() { # check <yes|no> <namespace> <verb> <resource[/name]> [--subresource=…]
    local expect="$1" ns="$2" verb="$3" resource="$4" extra="${5-}" got
    got="$(reader auth can-i "$verb" "$resource" ${extra:+"$extra"} -n "$ns" 2>/dev/null || true)"
    got="${got//[$'\r\n']/}"
    if [[ $got == "$expect" ]]; then
      printf '  PASS  %-18s %-6s %-36s -> %s\n' "$ns" "$verb" "$resource $extra" "$got"
    else
      printf '  FAIL  %-18s %-6s %-36s -> %s (expected %s)\n' "$ns" "$verb" "$resource $extra" "${got:-?}" "$expect"
      failures=$((failures + 1))
    fi
  }

  local who
  who="$(reader auth whoami -o 'jsonpath={.status.userInfo.username}' 2>/dev/null || true)"
  if [[ $who == "system:serviceaccount:${SA_NAMESPACE}:${SA_NAME}" ]]; then
    printf '  PASS  whoami %s\n' "$who"
  else
    printf '  FAIL  whoami %s\n' "${who:-?}"
    failures=$((failures + 1))
  fi

  local exp
  exp="$(token_exp "$OUT")"
  if [[ -n $exp ]] && ((exp > $(date +%s))); then
    printf '  PASS  token expires %s (renew with --rotate by %s)\n' \
      "$(date -u -d "@${exp}" '+%Y-%m-%dT%H:%MZ')" "$(date -u -d "@$((exp - 2 * 86400))" '+%Y-%m-%d')"
  else
    printf '  FAIL  token expiry unreadable or past\n'
    failures=$((failures + 1))
  fi

  local ns
  for ns in "${NAMESPACES[@]}"; do
    if ! reader get namespace "$ns" >/dev/null 2>&1; then
      log "namespace ${ns} does not exist: skipped"
      continue
    fi
    log "reads in ${ns}"
    check yes "$ns" list pods
    check yes "$ns" get pods --subresource=log
    check yes "$ns" list events
    check yes "$ns" list statefulsets.apps
    check yes "$ns" list cronjobs.batch
    log "and no writes, Secrets, ConfigMaps or shells in ${ns}"
    check no "$ns" get secrets
    check no "$ns" list secrets
    check no "$ns" get configmaps
    check no "$ns" create pods --subresource=exec
    check no "$ns" create pods --subresource=attach
    check no "$ns" create pods
    check no "$ns" delete pods
    check no "$ns" patch statefulsets.apps
    check no "$ns" patch deployments.apps
    check no "$ns" create jobs.batch
    check no "$ns" create serviceaccounts --subresource=token
  done

  log 'port-forwards: none (Prometheus runs with --web.enable-lifecycle, Tempo takes OTLP writes)'
  check no observability create pods/prometheus-kube-prometheus-stack-prometheus-0 --subresource=portforward
  check no observability create pods/tempo-0 --subresource=portforward
  check no observability create pods/grafana-0 --subresource=portforward
  check no observability create pods --subresource=portforward
  check no prod create pods --subresource=portforward
  check no prod-data create pods/redis-0 --subresource=portforward

  log 'cluster scope: CronJobs and Jobs everywhere, pods only in the namespaces above'
  local other
  for other in nginx-ingress cert-manager; do
    check yes "$other" list cronjobs.batch
    check yes "$other" list jobs.batch
    check no "$other" list pods
    check no "$other" get pods
    check no "$other" get pods --subresource=log
  done
  check yes default list nodes
  check yes default list namespaces
  check no default patch nodes
  check no default delete namespaces
  check no default impersonate users
  check no default create clusterrolebindings.rbac.authorization.k8s.io
  check no default create certificatesigningrequests.certificates.k8s.io

  if ((failures)); then
    die "${failures} check(s) did not match."
  fi
  log 'OK — every check matched'
}

if [[ $MODE == verify ]]; then
  verify
  exit 0
fi

[[ -f $HERE/local-reader-rbac.yaml ]] || die "local-reader-rbac.yaml must sit beside this script (${HERE})."
[[ -r $SERVER_CA ]] || die "${SERVER_CA} is not readable: this must run on a k3s SERVER node."

if [[ $MODE == rotate ]]; then
  # Deleting the ServiceAccount revokes every token minted for it.
  log "revoking: deleting ${SA_NAMESPACE}/${SA_NAME}"
  admin -n "$SA_NAMESPACE" delete serviceaccount "$SA_NAME" --ignore-not-found --wait=true
  rm -f "$OUT"
fi

log 'applying local-reader-rbac.yaml'
admin apply -f "$HERE/local-reader-rbac.yaml"
for ns in "${NAMESPACES[@]}"; do
  if ! admin get namespace "$ns" >/dev/null 2>&1; then
    log "namespace ${ns} does not exist: no RoleBinding there"
    continue
  fi
  admin -n "$ns" create rolebinding jeiger-local-reader \
    --clusterrole jeiger-local-reader-namespaced \
    --serviceaccount "${SA_NAMESPACE}:${SA_NAME}" \
    --dry-run=client -o yaml | admin apply -f -
done
if admin get namespace observability >/dev/null 2>&1; then
  # The Prometheus port-forward granted before the first install (TASK-108z):
  # the pod runs with --web.enable-lifecycle, so a forward could POST /-/quit.
  log 'removing the old observability port-forward grant, if present'
  admin -n observability delete role,rolebinding jeiger-local-reader-portforward --ignore-not-found
fi

log "minting a ${TOKEN_DURATION} token into ${OUT}"
token="$(admin -n "$SA_NAMESPACE" create token "$SA_NAME" --duration "$TOKEN_DURATION")"
[[ -n $token ]] || die 'kubectl create token returned nothing.'
tmp="$(mktemp "${OWNER_HOME}/.jeiger-local-reader.XXXXXX")"
trap 'rm -f "$tmp" "${tmp}.user" "${tmp}.merged"' EXIT
kubectl --kubeconfig "$tmp" config set-cluster jeiger --server "$API_SERVER" \
  --certificate-authority "$SERVER_CA" --embed-certs=true >/dev/null
printf 'apiVersion: v1\nkind: Config\nusers:\n- name: %s\n  user:\n    token: %s\n' "$SA_NAME" "$token" >"${tmp}.user"
KUBECONFIG="${tmp}:${tmp}.user" kubectl config view --flatten >"${tmp}.merged"
mv "${tmp}.merged" "$tmp"
rm -f "${tmp}.user"
kubectl --kubeconfig "$tmp" config set-context jeiger-local-reader --cluster jeiger \
  --user "$SA_NAME" --namespace prod >/dev/null
kubectl --kubeconfig "$tmp" config use-context jeiger-local-reader >/dev/null
chown "$OWNER:$(id -gn "$OWNER")" "$tmp"
chmod 0600 "$tmp"
mv "$tmp" "$OUT"
unset token
log "written: ${OUT} (copy it to the local machine, then delete it here)"

printf '\n'
verify
