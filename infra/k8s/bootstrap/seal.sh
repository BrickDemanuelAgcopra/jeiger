#!/usr/bin/env bash
# Seal a Secret for commit — the ADR-007 workflow, as one command.
#
#   ./seal.sh <namespace> <name> KEY=VALUE [KEY=VALUE ...]
#   ./seal.sh prod api-core-secrets JWT_SIGNING_KEY=... DATABASE_PASSWORD=...
#   ./seal.sh prod api-core-secrets --from-file=PII_KEY=/path/to/key
#
# Writes infra/k8s/secrets/<namespace>/<name>.sealedsecret.yaml, which is safe to
# commit: it can only be decrypted by the controller's private key, which never
# leaves the cluster.
#
# Three properties this script exists to guarantee, because each is easy to lose
# when people run kubeseal by hand:
#
#  1. The plaintext Secret never touches the disk and never reaches the API
#     server. `kubectl create secret --dry-run=client` builds the manifest in
#     memory and it is piped straight into kubeseal.
#  2. The values never reach the terminal, the shell history or a log. Pass them
#     through a file or a variable, not literally — the script reminds you.
#  3. The scope is `strict`, kubeseal's default: the sealed value is bound to this
#     exact namespace AND name. A `namespace-wide` or `cluster-wide` seal can be
#     renamed or moved into a namespace whose pods were never meant to read it,
#     and nothing about the manifest would look different afterwards.
#
# IMPORTANT: sealing needs the controller's *public* certificate, which this
# fetches live from the cluster. Sealing against the wrong cluster produces a
# manifest that applies cleanly and never unseals — the SealedSecret sits there
# with a decryption error in the controller's log and the pod it feeds comes up
# with no environment at all. Check your context first; the script prints it.

set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"

require_cmd kubectl kubeseal

(($# >= 3)) || die "usage: $0 <namespace> <name> KEY=VALUE [KEY=VALUE ...]
   or: $0 <namespace> <name> --from-file=KEY=/path/to/file"

NAMESPACE="$1"
NAME="$2"
shift 2

readonly SECRETS_DIR="${BOOTSTRAP_DIR}/../secrets/${NAMESPACE}"
readonly OUTPUT="${SECRETS_DIR}/${NAME}.sealedsecret.yaml"

kube get namespace "$NAMESPACE" >/dev/null 2>&1 ||
  die "namespace ${NAMESPACE} does not exist in this cluster. Run
03-apply-cluster-config.sh, or check you are pointed at the right cluster."

kube -n "$SEALED_SECRETS_NAMESPACE" get deployment "$SEALED_SECRETS_RELEASE-controller" >/dev/null 2>&1 ||
  kube -n "$SEALED_SECRETS_NAMESPACE" get deployment sealed-secrets-controller >/dev/null 2>&1 ||
  die "no sealed-secrets controller in ${SEALED_SECRETS_NAMESPACE}. Run
04-install-addons.sh first."

# Which cluster this is about to be sealed for. Printed rather than assumed,
# because a seal against the wrong cluster is silent until something needs the
# value.
context="$(kube config current-context 2>/dev/null || printf '(none)')"
server="$(kube config view --minify -o jsonpath='{.clusters[0].cluster.server}' 2>/dev/null || printf '(unknown)')"
log "sealing for ${NAMESPACE}/${NAME}"
printf '    context %s\n    server  %s\n' "$context" "$server"

# Warn about values that came from the command line. They are already in the
# shell's history by the time this runs, so the advice is about the next one.
for arg in "$@"; do
  if [[ $arg != --from-file=* && $arg != --from-env-file=* ]]; then
    warn "a literal value was passed on the command line. It is in your shell
history now. Prefer --from-file=KEY=/path, or KEY=\"\$VAR\" with the variable set
from a password manager, and clear the history entry."
    break
  fi
done

mkdir -p "$SECRETS_DIR"

# Build the Secret in memory and pipe it straight into kubeseal. Nothing is
# written to a temporary file — a temp file holding production key material is a
# temp file somebody's backup will find.
literals=()
for arg in "$@"; do
  case "$arg" in
    --from-file=* | --from-env-file=*) literals+=("$arg") ;;
    *=*) literals+=("--from-literal=${arg}") ;;
    *) die "not a KEY=VALUE pair or a --from-file=: ${arg}" ;;
  esac
done

set +o pipefail # so a kubeseal failure is reported, not masked by kubectl's exit
sealed="$(
  kubectl create secret generic "$NAME" \
    --namespace "$NAMESPACE" \
    --dry-run=client \
    -o yaml \
    "${literals[@]}" |
    kubeseal \
      --controller-namespace "$SEALED_SECRETS_NAMESPACE" \
      --controller-name sealed-secrets-controller \
      `# --namespace is the TARGET namespace, not the controller's, and it has` \
      `# to be explicit: with no namespace set on the kubeconfig context,` \
      `# kubeseal falls back to --controller-namespace and then refuses the` \
      `# input with "namespace mismatch", naming kube-system.` \
      --namespace "$NAMESPACE" \
      --scope strict \
      --format yaml
)"
set -o pipefail

[[ -n $sealed ]] || die 'kubeseal produced nothing. Is the controller reachable?'
grep -q 'kind: SealedSecret' <<<"$sealed" ||
  die "kubeseal's output is not a SealedSecret:
${sealed}"

{
  printf '# Sealed by infra/k8s/bootstrap/seal.sh — ADR-007.\n'
  printf '#\n'
  printf '# Scope: strict. This is decryptable ONLY as %s/%s; renaming it or\n' "$NAMESPACE" "$NAME"
  printf '# moving it to another namespace makes it permanently unreadable, which is the\n'
  printf '# point. Re-seal instead of editing.\n'
  printf '#\n'
  printf '# Rotating a value: change it at the source, run seal.sh again, commit the new\n'
  printf '# manifest, apply it, then `kubectl rollout restart` whatever consumes it — an\n'
  printf '# updated Secret does not restart a running pod, and the old value stays live in\n'
  printf '# its environment until something does.\n'
  printf '%s\n' "$sealed"
} >"$OUTPUT"

log "wrote ${OUTPUT}"
cat <<EOF

Next:

  git add $(realpath --relative-to="${BOOTSTRAP_DIR}/../.." "$OUTPUT" 2>/dev/null || printf '%s' "$OUTPUT")
  kubectl apply -f <that file>
  kubectl -n ${NAMESPACE} get secret ${NAME}     # exists once the controller unseals it

If the Secret does not appear, the controller's log says why:

  kubectl -n ${SEALED_SECRETS_NAMESPACE} logs deploy/sealed-secrets-controller
EOF
