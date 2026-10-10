#!/usr/bin/env bash
# Helm, then the four add-ons, then the assertion about metrics-server.
#
# Every install is `helm upgrade --install` at a pinned chart version with
# --rollback-on-failure, so running this twice is a no-op and a failed run leaves
# nothing half-applied for the next one to trip over.
#
# Why Helm at all, when ingress-nginx shipped a single static manifest: the NGINX
# Inc. controller's v5 line publishes a chart only — the `deployments/` tree of
# plain YAML no longer exists upstream. Since CLAUDE.md already specifies "Helm
# rolling deploys" for P38, the tool is one the fleet needs anyway.

set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"

require_cmd kubectl curl tar sha256sum

# --------------------------------------------------------------------------
# Helm
# --------------------------------------------------------------------------
install_helm() {
  if command -v helm >/dev/null 2>&1; then
    local have
    have="$(helm version --short 2>/dev/null | sed 's/+.*//')"
    if [[ $have == "$HELM_VERSION" ]]; then
      skip "helm ${HELM_VERSION} is already installed"
      return 0
    fi
    warn "helm ${have} is installed; this bootstrap pins ${HELM_VERSION}"
  fi

  local a tmp expected
  a="$(arch)"
  case "$a" in
    amd64) expected="$HELM_SHA256_AMD64" ;;
    arm64) expected="$HELM_SHA256_ARM64" ;;
    *) die "no Helm checksum for ${a} in versions.env" ;;
  esac

  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' RETURN

  log "installing helm ${HELM_VERSION} (${a})"
  fetch_verified \
    "https://get.helm.sh/helm-${HELM_VERSION}-linux-${a}.tar.gz" \
    "$expected" \
    "${tmp}/helm.tar.gz"
  tar -xzf "${tmp}/helm.tar.gz" -C "$tmp"
  install -m 0755 "${tmp}/linux-${a}/helm" /usr/local/bin/helm
}

# --------------------------------------------------------------------------
# kubeseal — the client half of ADR-007. Installed here because the workflow in
# docs/SEALED-SECRETS.md is useless without it, and because the release's own
# checksums file is the only trustworthy source for the binary.
# --------------------------------------------------------------------------
install_kubeseal() {
  local want="${SEALED_SECRETS_VERSION#v}"
  if command -v kubeseal >/dev/null 2>&1; then
    local have
    have="$(kubeseal --version 2>/dev/null | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' | head -1)"
    if [[ $have == "$want" ]]; then
      skip "kubeseal ${want} is already installed"
      return 0
    fi
    warn "kubeseal ${have:-unknown} is installed; this bootstrap pins ${want}"
  fi

  local a tmp expected
  a="$(arch)"
  case "$a" in
    amd64) expected="$KUBESEAL_SHA256_AMD64" ;;
    arm64) expected="$KUBESEAL_SHA256_ARM64" ;;
    *) die "no kubeseal checksum for ${a} in versions.env" ;;
  esac

  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' RETURN

  log "installing kubeseal ${want} (${a})"
  fetch_verified \
    "https://github.com/bitnami/sealed-secrets/releases/download/${SEALED_SECRETS_VERSION}/kubeseal-${want}-linux-${a}.tar.gz" \
    "$expected" \
    "${tmp}/kubeseal.tar.gz"
  tar -xzf "${tmp}/kubeseal.tar.gz" -C "$tmp" kubeseal
  install -m 0755 "${tmp}/kubeseal" /usr/local/bin/kubeseal
}

# --------------------------------------------------------------------------
# metrics-server — asserted, never installed.
#
# k3s bundles it. A second copy takes over the metrics.k8s.io APIService and the
# loser crash-loops; worse, while they fight, `kubectl top` and every HPA see
# intermittent "no metrics available", which looks like a broken autoscaler
# rather than a duplicated add-on.
# --------------------------------------------------------------------------
assert_metrics_server() {
  log 'checking the bundled metrics-server'
  if ! kube get apiservice v1beta1.metrics.k8s.io >/dev/null 2>&1; then
    die "metrics.k8s.io is not registered. k3s installs metrics-server unless
started with --disable metrics-server; check 02-install-k3s.sh's flags before
installing one by hand, because two copies fight over the same APIService."
  fi

  # Registered is not the same as serving: the APIService object exists from the
  # moment the manifest lands, and its Available condition is what says the
  # aggregation layer can actually reach the backend.
  available() {
    [[ "$(kube get apiservice v1beta1.metrics.k8s.io -o jsonpath='{.status.conditions[?(@.type=="Available")].status}')" == 'True' ]]
  }
  if ! retry 30 5 -- available; then
    die "v1beta1.metrics.k8s.io is registered but not Available after 150s:
$(kube get apiservice v1beta1.metrics.k8s.io -o jsonpath='{.status.conditions[*].message}')"
  fi

  # And Available is still not the same as answering, so ask it for a number.
  #
  # `kubectl top` rather than `kubectl get --raw /apis/metrics.k8s.io/...`,
  # deliberately: under Git Bash on a developer machine, MSYS rewrites any
  # argument that looks like a Unix path, so the --raw form requests
  # `C:/Program Files/Git/apis/...` and comes back 404 on a cluster that is
  # working perfectly. `top` passes no path and behaves the same everywhere.
  local rows
  rows="$(retry 30 5 -- kube top nodes --no-headers 2>/dev/null | wc -l | tr -d ' ')" ||
    die 'metrics.k8s.io is Available but `kubectl top nodes` returned nothing.'
  (( rows > 0 )) || die '`kubectl top nodes` returned no rows.'
  log "metrics-server is serving metrics for ${rows} node(s) — ${METRICS_SERVER_SOURCE}"
}

# --------------------------------------------------------------------------

install_helm
require_cmd helm

log "ingress: ${INGRESS_CHART_REPO} chart ${INGRESS_CHART_VERSION} (NGINX ${INGRESS_APP_VERSION})"
helm_install \
  "$INGRESS_RELEASE" "$INGRESS_CHART_REPO" "$INGRESS_CHART_VERSION" "$INGRESS_NAMESPACE" \
  --values "$(hostpath "${BOOTSTRAP_DIR}/values/nginx-ingress.values.yaml")"

log "cert-manager ${CERT_MANAGER_VERSION}"
helm repo add jetstack "$CERT_MANAGER_CHART_REPO" --force-update >/dev/null
helm repo update jetstack >/dev/null
helm_install \
  "$CERT_MANAGER_RELEASE" jetstack/cert-manager "$CERT_MANAGER_VERSION" "$CERT_MANAGER_NAMESPACE" \
  --values "$(hostpath "${BOOTSTRAP_DIR}/values/cert-manager.values.yaml")"

log "sealed-secrets ${SEALED_SECRETS_VERSION} (chart ${SEALED_SECRETS_CHART_VERSION})"
helm repo add sealed-secrets "$SEALED_SECRETS_CHART_REPO" --force-update >/dev/null
helm repo update sealed-secrets >/dev/null
helm_install \
  "$SEALED_SECRETS_RELEASE" sealed-secrets/sealed-secrets \
  "$SEALED_SECRETS_CHART_VERSION" "$SEALED_SECRETS_NAMESPACE" \
  --values "$(hostpath "${BOOTSTRAP_DIR}/values/sealed-secrets.values.yaml")"

log "KEDA ${KEDA_VERSION} (chart ${KEDA_CHART_VERSION})"
helm repo add kedacore "$KEDA_CHART_REPO" --force-update >/dev/null
helm repo update kedacore >/dev/null
helm_install \
  "$KEDA_RELEASE" kedacore/keda "$KEDA_CHART_VERSION" "$KEDA_NAMESPACE" \
  --values "$(hostpath "${BOOTSTRAP_DIR}/values/keda.values.yaml")"

install_kubeseal
assert_metrics_server

log 'add-ons installed:'
# helm_install's kubeconfig fallback, which a bare `helm list` does not get:
# on a k3s node it dialled localhost:8080 and ended a good run with an error.
if [[ -z ${KUBECONFIG-} && -r /etc/rancher/k3s/k3s.yaml ]]; then
  helm list --all-namespaces --kubeconfig /etc/rancher/k3s/k3s.yaml
else
  helm list --all-namespaces
fi
