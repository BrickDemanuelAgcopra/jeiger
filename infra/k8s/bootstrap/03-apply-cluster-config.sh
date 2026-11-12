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

# Gapless: k3s's pod template already spreads by hostname, so this only adds
# replicas and keeps the running one (see the manifest).
log 'CoreDNS: one per node, PDB, and kube-dns PreferSameNode'
apply_manifest "${BOOTSTRAP_DIR}/manifests/25-coredns.yaml"
# ONE host (ADR-178, HOST_MODE=ec2): "one per node" is one. Three replicas on a
# 4-vCPU node reserved 300m for nothing and, with the rest, left no room for a
# release's surge pod (TASK-235, 2026-11-12); a minAvailable-2 budget over one
# replica would block every drain.
if [[ ${HOST_MODE:-contabo} == ec2 ]]; then
  kube -n kube-system scale deployment coredns --replicas=1
  kube -n kube-system delete pdb coredns --ignore-not-found
fi
wait_rollout kube-system deployment/coredns

log 'applied. Current state:'
kube get namespaces \
  -L jeiger.com/env,jeiger.com/tier,pod-security.kubernetes.io/enforce
printf '\n'
kube get networkpolicy --all-namespaces \
  -o custom-columns='NAMESPACE:.metadata.namespace,NAME:.metadata.name,TYPES:.spec.policyTypes'
