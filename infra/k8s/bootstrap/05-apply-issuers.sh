#!/usr/bin/env bash
# ClusterIssuers. Runs after 04-install-addons.sh because these are cert-manager
# CRs and the CRDs do not exist until the chart is installed.
#
# Usage:
#   ACME_EMAIL=ops@example.com ./05-apply-issuers.sh
#   ACME_EMAIL=... DNS01_ZONE=jeiger.com ./05-apply-issuers.sh   # adds DNS-01
#   ACME_EMAIL=... DNS01_ZONE=jeiger.com DNS01_EXTRA_ZONES=brisrania.com \
#     ./05-apply-issuers.sh        # and lets it answer for more zones (TASK-117e)
#   ./05-apply-issuers.sh --local                                # local CA only
#
# The two ACME issuers are rendered from templates rather than committed as
# manifests, because of one field: the account email Let's Encrypt sends expiry
# and revocation notices to. A placeholder there is worse than no issuer, so this
# refuses to render without it.
#
# Rendered output goes to .rendered/ — git-ignored, because the DNS-01 template
# resolves a zone name and sits next to material that must never be committed.

set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"

require_cmd kubectl

LOCAL_ONLY=0
[[ ${1-} == '--local' ]] && LOCAL_ONLY=1

readonly RENDER_DIR="${BOOTSTRAP_DIR}/.rendered"
mkdir -p "$RENDER_DIR"
chmod 700 "$RENDER_DIR"

# render <template> <output> — substitutes only the ${NAME} placeholders the
# template documents. Deliberately not `envsubst`: that would expand every
# variable in the environment, and a manifest that silently absorbs $HOME or a
# stray $PATH is a manifest nobody can review.
render() {
  local template="$1" output="$2"
  local body
  body="$(cat "$template")"
  body="${body//\$\{ACME_EMAIL\}/${ACME_EMAIL-}}"
  body="${body//\$\{DNS01_ZONE\}/${DNS01_ZONE-}}"
  body="${body//\$\{DNS01_EXTRA_ZONE_ITEMS\}/${DNS01_EXTRA_ZONE_ITEMS-}}"
  printf '%s\n' "$body" >"$output"
  chmod 600 "$output"
  if grep -q '\${' "$output"; then
    die "unsubstituted placeholder left in $(basename "$output"):
$(grep -n '\${' "$output")"
  fi
}

wait_for_crd() {
  log 'waiting for the cert-manager CRDs and webhook'
  retry 30 5 -- kube get crd clusterissuers.cert-manager.io >/dev/null 2>&1 ||
    die 'clusterissuers.cert-manager.io does not exist. Run 04-install-addons.sh first.'
  # The CRD existing is not enough: the validating webhook rejects everything
  # until its own certificate is in place, and the error it gives then ("no
  # endpoints available") reads like a broken cluster rather than a race.
  wait_rollout "$CERT_MANAGER_NAMESPACE" deployment/cert-manager-webhook 300s
}

wait_for_crd

if ((LOCAL_ONLY)); then
  log 'local CA issuer (verification cluster only — never a Contabo host)'
  apply_manifest "${BOOTSTRAP_DIR}/manifests/90-local-ca-issuer.yaml"
  log 'waiting for the CA certificate to be issued'
  kube -n "$CERT_MANAGER_NAMESPACE" wait --for=condition=Ready \
    certificate/jeiger-local-ca --timeout=120s
else
  require_env ACME_EMAIL
  log "ACME issuers for ${ACME_EMAIL} (staging and production)"
  render "${BOOTSTRAP_DIR}/manifests/30-cluster-issuers.yaml.tmpl" \
    "${RENDER_DIR}/30-cluster-issuers.yaml"
  apply_manifest "${RENDER_DIR}/30-cluster-issuers.yaml"

  if [[ -n ${DNS01_ZONE-} ]]; then
    # A ClusterIssuer whose token is missing does not fail here. It fails on the
    # first renewal, months later, on a certificate something is depending on —
    # so the check is up front and fatal.
    if ! kube -n "$CERT_MANAGER_NAMESPACE" get secret cloudflare-api-token >/dev/null 2>&1; then
      die "DNS01_ZONE=${DNS01_ZONE} was given but the Secret cloudflare-api-token
does not exist in the ${CERT_MANAGER_NAMESPACE} namespace. Seal it first:

  ./seal.sh ${CERT_MANAGER_NAMESPACE} cloudflare-api-token api-token=\"\$CF_TOKEN\"

then commit the SealedSecret and apply it. See docs/SEALED-SECRETS.md."
    fi
    # Space-separated, each a plain domain name, rendered as more `- <zone>`
    # lines under the solver's `dnsZones` (TASK-117e: the media domain).
    DNS01_EXTRA_ZONE_ITEMS=''
    for zone in ${DNS01_EXTRA_ZONES-}; do
      [[ $zone =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$ ]] ||
        die "DNS01_EXTRA_ZONES has '${zone}', which is not a domain name."
      DNS01_EXTRA_ZONE_ITEMS+=$'\n'"            - ${zone}"
    done
    log "DNS-01 issuer for zone(s) ${DNS01_ZONE} ${DNS01_EXTRA_ZONES-}"
    render "${BOOTSTRAP_DIR}/manifests/31-cluster-issuer-dns01.yaml.tmpl" \
      "${RENDER_DIR}/31-cluster-issuer-dns01.yaml"
    apply_manifest "${RENDER_DIR}/31-cluster-issuer-dns01.yaml"
  else
    skip 'no DNS01_ZONE — skipping the DNS-01 issuer, so no wildcard certificate'
  fi
fi

log 'issuers:'
kube get clusterissuers -o custom-columns='NAME:.metadata.name,READY:.status.conditions[0].status,MESSAGE:.status.conditions[0].message'
