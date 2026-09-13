#!/usr/bin/env bash
# Namespaces, Pod Security Standards, quotas and NetworkPolicies.
#
# Runs before 04-install-addons.sh, and the order is load-bearing: a namespace
# that Helm creates with --create-namespace arrives with no Pod Security labels,
# and labelling it afterwards does not re-admit anything — the pods already
# scheduled keep running under no profile at all. Creating the namespaces first
# means the controller's own pods are admitted under `restricted` like everything
# else.
#
# Nothing here needs a CRD, which is why it can run before cert-manager exists.
# The ClusterIssuers are 05-apply-issuers.sh for exactly that reason.

set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"

require_cmd kubectl

log 'namespaces, with the PSS and selector labels every other manifest reads'
apply_manifest "${BOOTSTRAP_DIR}/manifests/00-namespaces.yaml"

log 'LimitRanges then ResourceQuotas — in that order, see the manifest'
apply_manifest "${BOOTSTRAP_DIR}/manifests/10-quotas.yaml"

log 'default-deny NetworkPolicies and their named exceptions'
apply_manifest "${BOOTSTRAP_DIR}/manifests/20-network-policies.yaml"

log 'applied. Current state:'
kube get namespaces \
  -L jeiger.app/env,jeiger.app/tier,pod-security.kubernetes.io/enforce
printf '\n'
kube get networkpolicy --all-namespaces \
  -o custom-columns='NAMESPACE:.metadata.namespace,NAME:.metadata.name,TYPES:.spec.policyTypes'
