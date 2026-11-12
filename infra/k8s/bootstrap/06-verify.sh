#!/usr/bin/env bash
# The acceptance checks for P36 · TASK-036, as something that runs.
#
#   ./06-verify.sh                 # against whatever $KUBECONFIG points at
#   ./06-verify.sh --local         # the k3s-in-Docker cluster, local CA issuer
#   ./06-verify.sh --cleanup       # remove the test Ingress and its pod
#
#   HOST_MODE=ec2 EXPECT_EXTERNAL_IP=3.14.206.214 ./06-verify.sh
#                                  # the single EC2 server (ADR-178): exactly one
#                                  # node, control plane + one-member etcd, the
#                                  # Elastic IP as its ExternalIP
#
# Four criteria, in the order the task states them:
#
#   1. `kubectl get nodes` Ready
#   2. a test Ingress with TLS serves 200
#   3. a pod in `default` cannot reach the data-store namespace
#   4. the add-ons are running and metrics-server is serving
#
# Check 3 asserts BOTH directions. A NetworkPolicy that denies everything passes
# the "default cannot reach it" half, and a cluster whose CNI ignores
# NetworkPolicy entirely passes nothing — so the run also proves that a pod which
# *should* reach the data namespace does.
#
# Everything it prints is the evidence. Redirect it into evidence/acceptance.txt.

set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"

require_cmd kubectl curl

LOCAL=0
CLEANUP=0
case "${1-}" in
  --local) LOCAL=1 ;;
  --cleanup) CLEANUP=1 ;;
  '') ;;
  *) die "unknown argument: $1" ;;
esac

readonly HOST_MODE="${HOST_MODE:-contabo}"
[[ $HOST_MODE == contabo || $HOST_MODE == ec2 ]] ||
  die "HOST_MODE must be contabo or ec2, not '${HOST_MODE}'"

readonly TEST_NS=staging
readonly TEST_HOST=ingress-test.staging.jeiger.com
# Pinned by digest like everything else; this one is the multi-architecture index
# digest for alpine/curl:8.22.0.
readonly PROBE_IMAGE='alpine/curl:8.22.0@sha256:d7720f8cffb47e7a80d01fb2c1b38562fab0e436948537e9b77dc312d29d12d6'

cleanup() {
  log 'removing the test Ingress and its pod'
  kube -n "$TEST_NS" delete -f "$(hostpath "${BOOTSTRAP_DIR}/manifests/91-test-ingress.yaml")" \
    --ignore-not-found --wait=false 2>/dev/null || true
  kube -n "$TEST_NS" delete secret jeiger-ingress-test-tls --ignore-not-found 2>/dev/null || true
  kube -n default delete pod netpol-probe --ignore-not-found --wait=false 2>/dev/null || true
  kube -n "$TEST_NS" delete pod netpol-probe-allowed --ignore-not-found --wait=false 2>/dev/null || true
  kube -n prod-data delete deployment,service netpol-target --ignore-not-found --wait=false 2>/dev/null || true
  log 'done.'
}

if ((CLEANUP)); then
  cleanup
  exit 0
fi

PASS=0
FAIL=0
pass() {
  printf '%s  PASS%s  %s\n' "$C_GREEN" "$C_OFF" "$*"
  PASS=$((PASS + 1))
}
fail() {
  printf '%s  FAIL%s  %s\n' "$C_RED" "$C_OFF" "$*"
  FAIL=$((FAIL + 1))
}

printf 'JEIGER — cluster bootstrap acceptance\n'
printf '=====================================\n\n'
printf 'P36 . TASK-036 . infra/k8s/bootstrap . %s\n' "$(date -u '+%Y-%m-%d %H:%M:%SZ')"
printf 'kubeconfig: %s\n' "${KUBECONFIG:-/etc/rancher/k3s/k3s.yaml}"
printf 'context:    %s\n\n' "$(kube config current-context 2>/dev/null || printf '(in-cluster)')"

# ---------------------------------------------------------------------------
log '1. nodes Ready'
# ---------------------------------------------------------------------------
kube get nodes -o wide
if kube get nodes -o jsonpath='{range .items[*]}{.metadata.name}{"="}{range .status.conditions[?(@.type=="Ready")]}{.status}{end}{"\n"}{end}' |
  grep -qv '=True$'; then
  fail 'at least one node is not Ready'
else
  node_count="$(kube get nodes --no-headers | wc -l | tr -d ' ')"
  pass "every node Ready (${node_count})"
fi

# The single EC2 server (ADR-178, 02-install-k3s.sh K3S_ROLE=server-single).
# Asserted rather than assumed: a stray agent or a second server would bring
# back exactly the spread the single-node overlays removed.
if [[ $HOST_MODE == ec2 ]]; then
  node_count="$(kube get nodes --no-headers | wc -l | tr -d ' ')"
  if [[ $node_count == 1 ]]; then
    pass 'exactly one node (HOST_MODE=ec2)'
  else
    fail "HOST_MODE=ec2 expects exactly one node, found ${node_count}"
  fi
  roles="$(kube get nodes -o jsonpath='{range .items[*]}{.metadata.labels}{"\n"}{end}' 2>/dev/null)"
  for role in control-plane etcd; do
    if grep -q "node-role.kubernetes.io/${role}" <<<"$roles"; then
      pass "the node carries the ${role} role (one-member embedded etcd, --cluster-init)"
    else
      fail "the node has no ${role} role — 02-install-k3s.sh K3S_ROLE=server-single sets --cluster-init"
    fi
  done
  external="$(kube get nodes -o jsonpath='{.items[0].status.addresses[?(@.type=="ExternalIP")].address}' 2>/dev/null)"
  internal="$(kube get nodes -o jsonpath='{.items[0].status.addresses[?(@.type=="InternalIP")].address}' 2>/dev/null)"
  printf '    InternalIP %s  ExternalIP %s\n' "${internal:-<none>}" "${external:-<none>}"
  if [[ -n ${EXPECT_EXTERNAL_IP-} ]]; then
    if [[ $external == "$EXPECT_EXTERNAL_IP" ]]; then
      pass "ExternalIP is the Elastic IP ${EXPECT_EXTERNAL_IP}"
    else
      fail "ExternalIP is '${external:-<none>}', expected ${EXPECT_EXTERNAL_IP} (--node-external-ip)"
    fi
  fi
  if [[ -n $internal && $internal != "$external" ]]; then
    pass "InternalIP ${internal} is the private address, not the Elastic IP"
  else
    fail "InternalIP '${internal:-<none>}' — expected the private 172.31.x address (--node-ip)"
  fi
fi
printf '\n'

# ---------------------------------------------------------------------------
log '2. namespaces, Pod Security Standards and quotas'
# ---------------------------------------------------------------------------
kube get namespaces prod staging prod-data staging-data prod-restore staging-restore nginx-ingress \
  observability observability-node -L jeiger.com/env,jeiger.com/tier,pod-security.kubernetes.io/enforce
printf '\n'
# The two `*-restore` namespaces arrived with P37 and `observability` with P40.
# They all enforce `restricted`: the only namespace that cannot is nginx-ingress,
# and the reason is hostPort rather than anything about the workload.
#
# `observability` staying on this list is the check behind ADR-047 section 4. The
# whole reason `prometheus-node-exporter` is disabled is that admitting it would
# need a second `privileged` namespace — so if this line ever starts failing,
# somebody has turned the exporter on and relaxed the namespace to make it fit.
for ns in prod staging prod-data staging-data prod-restore staging-restore observability; do
  level="$(kube get namespace "$ns" -o jsonpath='{.metadata.labels.pod-security\.kubernetes\.io/enforce}')"
  if [[ $level == 'restricted' ]]; then
    pass "${ns} enforces restricted"
  else
    fail "${ns} enforces '${level}', expected restricted"
  fi
done
# The one documented exception. Asserted as `privileged` on purpose: if somebody
# "fixes" it to restricted the ingress controller stops being admitted, and this
# check is what says so instead of a CrashLoop nobody connects to this file.
level="$(kube get namespace nginx-ingress -o jsonpath='{.metadata.labels.pod-security\.kubernetes\.io/enforce}')"
if [[ $level == 'privileged' ]]; then
  pass 'nginx-ingress enforces privileged (hostPort — see 00-namespaces.yaml)'
else
  fail "nginx-ingress enforces '${level}'; hostPort needs privileged"
fi

# THE SECOND documented exception, added by P40. node-exporter needs hostPID,
# hostNetwork and a hostPath mount of `/`, so `observability-node` cannot be
# `restricted` either — and it holds that one DaemonSet and nothing else, which is
# what keeps the exemption narrow. Asserted as `privileged` on purpose: "fixing" it
# to restricted silently stops every node metric, and PDD 17s disk alert with it.
level="$(kube get namespace observability-node -o jsonpath='{.metadata.labels.pod-security\.kubernetes\.io/enforce}' 2>/dev/null || true)"
if [[ $level == 'privileged' ]]; then
  pass 'observability-node enforces privileged (node-exporter — see 00-namespaces.yaml)'
else
  fail "observability-node enforces '${level:-nothing}'; node-exporter needs privileged"
fi
printf '\n'
kube get resourcequota --all-namespaces \
  -o custom-columns='NAMESPACE:.metadata.namespace,NAME:.metadata.name,CPU-REQ:.spec.hard.requests\.cpu,MEM-REQ:.spec.hard.requests\.memory,PODS:.spec.hard.pods,LB:.spec.hard.services\.loadbalancers'
printf '\n'

# A LoadBalancer Service next to a database is the one internet exposure a
# NetworkPolicy cannot see, so the quota that forbids it is asserted directly.
if kube -n prod-data create service loadbalancer should-not-exist --tcp=5432:5432 \
  --dry-run=server >/dev/null 2>&1; then
  fail 'prod-data accepted a LoadBalancer Service — the quota is not in force'
  kube -n prod-data delete service should-not-exist --ignore-not-found >/dev/null 2>&1 || true
else
  pass 'prod-data refuses a LoadBalancer Service (quota services.loadbalancers=0)'
fi
printf '\n'

# ---------------------------------------------------------------------------
log '3. add-ons'
# ---------------------------------------------------------------------------
# One --namespace per call: `-n a -n b` keeps only the last, which quietly
# printed cert-manager's pods and none of the ingress controller's.
for ns in nginx-ingress cert-manager kube-system keda; do
  kube get pods -n "$ns" -o wide --no-headers 2>/dev/null |
    grep -E 'nginx-ingress|cert-manager|sealed-secrets|keda' |
    sed "s/^/${ns}  /" || true
done
for target in \
  "nginx-ingress daemonset/nginx-ingress-controller" \
  "cert-manager deployment/cert-manager" \
  "cert-manager deployment/cert-manager-webhook" \
  "kube-system deployment/sealed-secrets-controller" \
  "keda deployment/keda-operator" \
  "keda deployment/keda-operator-metrics-apiserver" \
  "keda deployment/keda-admission-webhooks"; do
  read -r ns obj <<<"$target"
  if kube -n "$ns" rollout status "$obj" --timeout=120s >/dev/null 2>&1; then
    pass "${ns}/${obj} rolled out"
  else
    fail "${ns}/${obj} is not ready"
  fi
done

# `top`, not `get --raw /apis/...`: see the note in 04-install-addons.sh — Git
# Bash rewrites path-shaped arguments and the --raw form 404s on a healthy cluster.
if kube top nodes --no-headers >/dev/null 2>&1; then
  pass "metrics.k8s.io is serving (${METRICS_SERVER_SOURCE})"
  kube top nodes
else
  fail 'metrics.k8s.io is not serving'
fi

# CoreDNS, one per node (TASK-108z, manifests/25-coredns.yaml). k3s keeps
# managing CoreDNS, so these catch a k3s upgrade that starts setting one of the
# three fields back.
nodes="$(kube get nodes --no-headers 2>/dev/null | grep -c ' Ready ' || true)"
dns_nodes="$(kube -n kube-system get pods -l k8s-app=kube-dns --field-selector=status.phase=Running \
  --no-headers -o custom-columns=NODE:.spec.nodeName 2>/dev/null | sort -u | grep -c . || true)"
if [[ $nodes -gt 0 && $dns_nodes == "$nodes" ]]; then
  pass "CoreDNS runs on all ${nodes} Ready nodes"
else
  fail "CoreDNS runs on ${dns_nodes} of ${nodes} Ready nodes (25-coredns.yaml: replicas, hostname spread)"
fi
if [[ "$(kube -n kube-system get svc kube-dns -o 'jsonpath={.spec.trafficDistribution}' 2>/dev/null)" == PreferSameNode ]]; then
  pass 'kube-dns routes each lookup to its own node (trafficDistribution PreferSameNode)'
else
  fail 'kube-dns has no trafficDistribution PreferSameNode (25-coredns.yaml)'
fi
if [[ $HOST_MODE == ec2 ]]; then
  # One replica on one host (03-apply-cluster-config.sh): a budget would block drains.
  if kube -n kube-system get pdb coredns >/dev/null 2>&1; then
    fail 'CoreDNS has a PodDisruptionBudget on the one EC2 host — it blocks every drain'
  else
    pass 'CoreDNS has no PodDisruptionBudget (one host)'
  fi
elif [[ "$(kube -n kube-system get pdb coredns -o 'jsonpath={.spec.minAvailable}' 2>/dev/null)" == 2 ]]; then
  pass 'CoreDNS PodDisruptionBudget keeps 2 available'
else
  fail 'CoreDNS PodDisruptionBudget minAvailable 2 is missing (25-coredns.yaml)'
fi

# KEDA (P38 . ADR-045). Two things, and the second is the one worth asserting.
#
# The CRDs, because `infra/helm/jeiger` renders a ScaledObject and a
# ClusterTriggerAuthentication, and an install against a cluster without them
# fails at apply time with "no matches for kind".
for crd in scaledobjects.keda.sh clustertriggerauthentications.keda.sh; do
  if kube get crd "$crd" >/dev/null 2>&1; then
    pass "CRD ${crd} is installed"
  else
    fail "CRD ${crd} is missing - 04-install-addons.sh did not install KEDA"
  fi
done

# And that the operator can NOT read Secrets outside its own namespace. This is
# the whole point of `permissions.operator.restrict.secret` in
# values/keda.values.yaml: the chart's DEFAULT grants list/watch on secrets
# cluster-wide, which would hand the autoscaler every database password, every
# Stripe key and the PII encryption key in order to read one Redis password. A
# values edit that quietly restored the default would be invisible without this.
keda_sa='system:serviceaccount:keda:keda-operator'
if [[ "$(kube auth can-i list secrets --all-namespaces --as "$keda_sa" 2>/dev/null)" == 'no' ]]; then
  pass 'the KEDA operator cannot list secrets cluster-wide'
else
  fail 'the KEDA operator CAN list secrets cluster-wide - check permissions.operator.restrict.secret'
fi
if [[ "$(kube auth can-i get secrets -n keda --as "$keda_sa" 2>/dev/null)" == 'yes' ]]; then
  pass 'the KEDA operator can read secrets in its own namespace'
else
  fail 'the KEDA operator cannot read secrets in `keda`; ClusterTriggerAuthentication will not resolve'
fi
printf '\n'

# ---------------------------------------------------------------------------
log '4. a test Ingress with TLS'
# ---------------------------------------------------------------------------
# DNS-01 against Let's Encrypt's staging endpoint: HTTP-01 cannot issue behind
# the NGINX Inc. controller, which rejects the solver's second Ingress for a host
# (31-cluster-issuer-dns01.yaml.tmpl). Staging, because a failed test must not
# spend the production rate limit.
issuer='letsencrypt-dns01-staging'
if ((LOCAL)); then
  issuer='jeiger-local-ca'
  log "local run: issuing from ${issuer}, because Let's Encrypt cannot reach a"
  log "cluster no public DNS points at. What this proves is the cert-manager ->"
  log 'Secret -> NGINX path; ACME itself stays unexercised.'
fi

apply_manifest "${BOOTSTRAP_DIR}/manifests/91-test-ingress.yaml"
kube -n "$TEST_NS" annotate ingress jeiger-ingress-test \
  "cert-manager.io/cluster-issuer=${issuer}" --overwrite >/dev/null
wait_rollout "$TEST_NS" deployment/jeiger-ingress-test 180s

log 'waiting for the certificate'
if kube -n "$TEST_NS" wait --for=condition=Ready certificate/jeiger-ingress-test-tls --timeout=180s >/dev/null 2>&1; then
  pass "certificate issued by ${issuer}"
  kube -n "$TEST_NS" get certificate jeiger-ingress-test-tls \
    -o custom-columns='NAME:.metadata.name,READY:.status.conditions[0].status,ISSUER:.spec.issuerRef.name,SECRET:.spec.secretName,NOTAFTER:.status.notAfter'
else
  fail 'the certificate never became Ready'
  kube -n "$TEST_NS" describe certificate jeiger-ingress-test-tls 2>/dev/null | tail -20
fi
printf '\n'

# The sticky-cookie and websocket annotations are only real if the controller
# accepted them, so the request checks for the cookie rather than trusting the
# annotation to be spelled correctly. This is exactly the check that would have
# failed under ingress-nginx's annotation names.
https_port="${JEIGER_INGRESS_HTTPS_PORT:-443}"
edge="${JEIGER_INGRESS_ADDRESS:-127.0.0.1}"

# --insecure, and then a stronger check than chain validation would have been.
#
# Validating the chain with --cacert is not portable: curl built against Windows
# Schannel rejects a CA bundle outright and - worse - does it by failing the
# request with no message at all, which reads exactly like an unreachable ingress.
# So the request is made with --insecure and the certificate is checked separately,
# by comparing the SHA-256 fingerprint NGINX presents with the tls.crt cert-manager
# wrote into the Secret. That answers a sharper question than "did it chain": it
# says NGINX is serving *this* certificate, not a default or a stale one.
log "GET https://${TEST_HOST}/ via ${edge}:${https_port}"
response="$(retry 12 5 -- curl --silent --show-error --include --insecure --max-time 10 \
  --resolve "${TEST_HOST}:${https_port}:${edge}" \
  "https://${TEST_HOST}:${https_port}/" 2>&1)" || response='(request failed)'

printf '%s\n' "$response" | sed -n '1,14p' | sed 's/^/    /'
printf '\n'

if grep -qE '^HTTP/[0-9.]+ 200' <<<"$response"; then
  pass 'the test Ingress serves 200 over TLS'
else
  fail 'the test Ingress did not serve 200 over TLS'
fi

if grep -qi 'set-cookie: *jeiger_room' <<<"$response"; then
  pass 'nginx.org/sticky-cookie-services is in force (jeiger_room was set)'
else
  fail 'no jeiger_room cookie — the sticky-session annotation was not applied'
fi

if grep -qi 'strict-transport-security' <<<"$response"; then
  pass 'HSTS is set'
else
  fail 'no Strict-Transport-Security header'
fi

# Is the certificate on the wire the one cert-manager issued?
if command -v openssl >/dev/null 2>&1; then
  fingerprint() { openssl x509 -noout -fingerprint -sha256 2>/dev/null | sed 's/.*=//'; }
  served="$(openssl s_client -connect "${edge}:${https_port}" -servername "$TEST_HOST" \
    </dev/null 2>/dev/null | openssl x509 2>/dev/null | fingerprint)"
  issued="$(kube -n "$TEST_NS" get secret jeiger-ingress-test-tls \
    -o jsonpath='{.data.tls\.crt}' | base64 -d | fingerprint)"
  printf '    served  %s\n    issued  %s\n' "${served:-<none>}" "${issued:-<none>}"
  if [[ -n $served && $served == "$issued" ]]; then
    pass 'NGINX is serving exactly the certificate cert-manager issued'
  else
    fail 'the certificate on the wire is not the one in the Secret'
  fi
else
  warn 'no openssl; skipping the certificate-identity check'
fi
printf '\n'

# ---------------------------------------------------------------------------
log '5. NetworkPolicy — a pod in default cannot reach the data-store namespace'
# ---------------------------------------------------------------------------
# A target in prod-data to aim at. It is labelled as if it were a store, and the
# namespace's default-deny is what has to refuse the caller — nothing about the
# target itself.
cat <<YAML | kube apply -f - >/dev/null
apiVersion: apps/v1
kind: Deployment
metadata:
  name: netpol-target
  namespace: prod-data
spec:
  replicas: 1
  selector:
    matchLabels:
      app.kubernetes.io/name: netpol-target
  template:
    metadata:
      labels:
        app.kubernetes.io/name: netpol-target
    spec:
      automountServiceAccountToken: false
      containers:
        - name: whoami
          image: traefik/whoami:v1.12.0@sha256:c4717a8d1f0134a7444e24f881160e033991f23027c6c5a9a3f8fd22e70d1d44
          args: ["--port", "8080"]
          ports:
            - containerPort: 8080
          # 64Mi, not 32Mi: prod-data's LimitRange sets a 64Mi per-container floor
          # because the things that normally live here are databases. A smaller
          # request is refused by admission — which is the LimitRange working, and
          # was how this manifest got corrected.
          resources:
            requests:
              cpu: 10m
              memory: 64Mi
            limits:
              cpu: 100m
              memory: 128Mi
          securityContext:
            runAsNonRoot: true
            runAsUser: 65532
            allowPrivilegeEscalation: false
            readOnlyRootFilesystem: true
            capabilities:
              drop: [ALL]
      securityContext:
        seccompProfile:
          type: RuntimeDefault
---
apiVersion: v1
kind: Service
metadata:
  name: netpol-target
  namespace: prod-data
spec:
  selector:
    app.kubernetes.io/name: netpol-target
  ports:
    - port: 8080
YAML
wait_rollout prod-data deployment/netpol-target 180s

target="netpol-target.prod-data.svc.cluster.local:8080"

# probe <namespace> <pod-name> <label> <value> — one curl with a short deadline,
# printing either the HTTP status or BLOCKED.
#
# Written out as a manifest rather than with `kubectl run`, because `prod` enforces
# Pod Security Standards `restricted` and `kubectl run`'s generated pod carries no
# securityContext at all: admission refuses it, the probe never runs, and the half
# of this check that proves the *allow* rule silently reports nothing. Which is
# itself a small demonstration that the PSS labels are in force.
probe() {
  local ns="$1" name="$2" label="$3" value="$4"
  kube -n "$ns" delete pod "$name" --ignore-not-found --wait=true >/dev/null 2>&1 || true
  cat <<YAML | kube apply -f - >/dev/null 2>&1
apiVersion: v1
kind: Pod
metadata:
  name: ${name}
  namespace: ${ns}
  labels:
    ${label}: "${value}"
spec:
  restartPolicy: Never
  automountServiceAccountToken: false
  containers:
    - name: probe
      image: ${PROBE_IMAGE}
      command:
        - sh
        - -c
        # Ten tries, 3 s apart: kube-router adds a new pod's IP to the policy
        # ipsets on its next sync, so a single curl from a pod seconds old was
        # refused on the allowed path too (first production bootstrap, TASK-096b).
        # A blocked path stays blocked across all ten.
        - for i in 1 2 3 4 5 6 7 8 9 10; do c="\$(curl --silent --max-time 6 -o /dev/null -w '%{http_code}' http://${target}/)" && { echo "\$c"; exit 0; }; sleep 3; done; echo BLOCKED
      resources:
        requests:
          cpu: 10m
          memory: 64Mi
        limits:
          cpu: 100m
          memory: 128Mi
      securityContext:
        runAsNonRoot: true
        runAsUser: 65532
        allowPrivilegeEscalation: false
        readOnlyRootFilesystem: true
        capabilities:
          drop: [ALL]
  securityContext:
    seccompProfile:
      type: RuntimeDefault
YAML
  kube -n "$ns" wait --for=jsonpath='{.status.phase}'=Succeeded "pod/${name}" --timeout=120s >/dev/null 2>&1 ||
    kube -n "$ns" wait --for=jsonpath='{.status.phase}'=Failed "pod/${name}" --timeout=30s >/dev/null 2>&1 || true
  # `|| true` on the logs: a pod admission refused has none, and this check has to
  # report that rather than taking the whole run down with it.
  kube -n "$ns" logs "$name" 2>/dev/null | tr -d '\r\n' || true
}

log "from default/netpol-probe -> ${target}  (must be blocked)"
denied="$(probe default netpol-probe jeiger.com/probe denied)"
printf '    result: %s\n' "${denied:-<no output>}"
if [[ $denied == *BLOCKED* || -z $denied ]]; then
  pass 'a pod in default cannot reach prod-data'
else
  fail "a pod in default reached prod-data (got '${denied}') — the default-deny is not in force"
fi

log "from prod/netpol-probe-allowed (jeiger.com/data-client=true) -> ${target}  (must succeed)"
# Same request from the namespace and label CLAUDE.md says may reach a data store.
# Without this half, a cluster that drops everything would look like a pass.
allowed="$(probe prod netpol-probe-allowed jeiger.com/data-client true)"
printf '    result: %s\n' "${allowed:-<no output>}"
if [[ $allowed == 200 ]]; then
  pass 'a data-client pod in prod does reach prod-data'
else
  fail "a data-client pod in prod did not reach prod-data (got '${allowed}')"
fi
kube -n prod delete pod netpol-probe-allowed --ignore-not-found --wait=false >/dev/null 2>&1 || true
kube -n default delete pod netpol-probe --ignore-not-found --wait=false >/dev/null 2>&1 || true
printf '\n'

# ---------------------------------------------------------------------------
log '6. Sealed Secrets — a full seal, apply, unseal round trip'
# ---------------------------------------------------------------------------
# Not just --fetch-cert. The question worth answering is whether a manifest this
# repository would commit actually decrypts in this cluster, because the failure
# mode is silent: a SealedSecret sealed against the wrong controller applies
# cleanly and never unseals, and the pod it feeds starts with no environment.
if command -v kubeseal >/dev/null 2>&1; then
  if kubeseal --controller-namespace "$SEALED_SECRETS_NAMESPACE" \
    --controller-name sealed-secrets-controller \
    --fetch-cert >/dev/null 2>&1; then
    pass 'kubeseal --fetch-cert returns the sealing certificate'

    seal_probe="seal-roundtrip-$$"
    seal_value="probe-$(date -u '+%s')"
    if bash "${BOOTSTRAP_DIR}/seal.sh" "$TEST_NS" "$seal_probe" "PROBE=${seal_value}" >/dev/null 2>&1; then
      sealed_file="${BOOTSTRAP_DIR}/../secrets/${TEST_NS}/${seal_probe}.sealedsecret.yaml"
      apply_manifest "$sealed_file" >/dev/null
      unsealed=''
      for _ in 1 2 3 4 5 6 7 8 9 10; do
        unsealed="$(kube -n "$TEST_NS" get secret "$seal_probe" \
          -o jsonpath='{.data.PROBE}' 2>/dev/null | base64 -d 2>/dev/null || true)"
        [[ -n $unsealed ]] && break
        sleep 2
      done
      if [[ $unsealed == "$seal_value" ]]; then
        pass 'a sealed secret applies and the controller unseals it to the right value'
      else
        fail "the SealedSecret did not unseal (got '${unsealed:-<nothing>}')"
        kube -n "$SEALED_SECRETS_NAMESPACE" logs deploy/sealed-secrets-controller --tail=10 2>/dev/null || true
      fi
      # The probe is a throwaway; nothing sealed by a test belongs in the repo.
      rm -f "$sealed_file"
      rmdir "$(dirname "$sealed_file")" 2>/dev/null || true
      rmdir "${BOOTSTRAP_DIR}/../secrets" 2>/dev/null || true
      kube -n "$TEST_NS" delete sealedsecret "$seal_probe" --ignore-not-found --wait=false >/dev/null 2>&1 || true
      kube -n "$TEST_NS" delete secret "$seal_probe" --ignore-not-found --wait=false >/dev/null 2>&1 || true
    else
      fail 'seal.sh could not produce a SealedSecret'
    fi
  else
    fail 'kubeseal cannot fetch the controller certificate'
  fi
else
  warn 'kubeseal is not on PATH; skipping the sealing checks'
fi
printf '\n'

# ---------------------------------------------------------------------------
# The release pipeline's way in (P39 · TASK-039; ADR-046)
#
# Only what can be checked WITHOUT a GitHub token. The authorisation matrix
# proper is `07-ci-access.sh --verify`, which needs to know the repository name;
# what belongs here is that the door is shut to everyone else.
# ---------------------------------------------------------------------------
printf 'Release pipeline access\n'

if kube get clusterrole jeiger-deployer >/dev/null 2>&1; then
  pass 'the jeiger-deployer ClusterRole exists (07-ci-access.sh has run)'

  # It exists to read one namespace and own one KEDA object. A `secrets` rule
  # here would be a cluster-wide read of every credential in the fleet wearing
  # a least-privilege name.
  if kube get clusterrole jeiger-deployer -o jsonpath='{.rules[*].resources}' 2>/dev/null |
    tr -d '\r' | grep -q 'secrets'; then
    fail 'the jeiger-deployer ClusterRole grants secrets CLUSTER-WIDE'
  else
    pass 'it grants no cluster-wide access to secrets'
  fi
else
  warn 'jeiger-deployer is absent; run 07-ci-access.sh (CI cannot deploy until it has)'
fi

# Anonymous requests. `anonymous-auth=false` is in the same k3s drop-in as the
# authenticator, and a cluster that answers an unauthenticated request has
# neither.
api_url="$(kube config view --minify -o jsonpath='{.clusters[0].cluster.server}' 2>/dev/null | tr -d '\r')"
if [[ -n $api_url ]] && command -v curl >/dev/null 2>&1; then
  anon="$(curl -sk -o /dev/null -w '%{http_code}' --max-time 15 "${api_url}/api/v1/namespaces" || printf '000')"
  if [[ $anon == '401' ]]; then
    pass 'an anonymous request to the API server is refused 401'
  elif [[ $anon == '403' ]]; then
    # 403 means anonymous auth is ON and RBAC happened to refuse. That is one
    # policy change away from being a read.
    fail 'anonymous authentication is enabled (403, not 401) — set anonymous-auth=false'
  else
    fail "an anonymous request answered ${anon}, which is neither 401 nor 403"
  fi

  # A token with GitHub's issuer and every claim the authenticator wants, and
  # no valid signature. If this is ever accepted, the signature is not being
  # checked and the whole arrangement is decorative.
  forged="$(printf '%s' '{"alg":"RS256","typ":"JWT"}' | base64 | tr '+/' '-_' | tr -d '=\n')"
  forged="${forged}.$(printf '%s' '{"iss":"https://token.actions.githubusercontent.com","sub":"repo:x/y:environment:prod"}' | base64 | tr '+/' '-_' | tr -d '=\n').bm90LWEtc2lnbmF0dXJl"
  bogus="$(curl -sk -o /dev/null -w '%{http_code}' --max-time 15 \
    -H "Authorization: Bearer ${forged}" "${api_url}/api/v1/namespaces" || printf '000')"
  if [[ $bogus == '401' ]]; then
    pass 'an unsigned GitHub-shaped token is refused 401'
  else
    fail "an unsigned GitHub-shaped token answered ${bogus} — expected 401"
  fi
else
  warn 'no API server URL or no curl; skipping the anonymous-access checks'
fi
printf '\n'

# ---------------------------------------------------------------------------
printf -- '-----------------------------------------------------------------\n'
printf '%d passed, %d failed\n' "$PASS" "$FAIL"
if ((LOCAL)); then
  cat <<'EOF'

Not proven by this run, and not claimed anywhere:

  * Embedded etcd across three servers. This is one node, so --cluster-init is
    code-reviewed rather than executed.
  * ACME. Neither HTTP-01 nor DNS-01 has issued a certificate, because no public
    DNS name points at this cluster. The path from a Certificate to a Secret to
    NGINX serving it is what was checked.
  * UFW, and the hostPorts reaching a real node's :80/:443 from the internet.
    evidence/ufw-status.redacted.txt is the rule set, captured from a container.

All three are the P36 prerequisite docs/IMPLEMENTATION_PLAN.md §0.4 names —
"Contabo VPS SSH + domain DNS" — and they close in P41, not here.
EOF
fi
((FAIL == 0)) || exit 1
