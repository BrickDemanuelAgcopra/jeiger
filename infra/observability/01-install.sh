#!/usr/bin/env bash
# The observability stack (PDD §17 · P40 · TASK-040 · ADR-047).
#
#   ./01-install.sh staging        # the stack, sized for staging
#   ./01-install.sh prod           # the stack, sized for production
#   ./01-install.sh staging --skip-stores
#                                 # everything except the per-environment store
#                                 # scrapes, for a cluster with no infra/k8s/data
#   ./01-install.sh staging --scrapes-only
#                                 # ONLY the per-environment store scrapes. This is
#                                 # how a cluster running both environments gets
#                                 # both sets without resizing the shared stack.
#   ./01-install.sh staging --rules-only
#                                 # ONLY alerts/*.rules.yaml and loki-rules/*.yaml,
#                                 # re-applied. The
#                                 # symmetric partner of `03-dashboards.sh`: editing
#                                 # a threshold should not mean five helm upgrades.
#
# Five charts, then the things that make them JEIGER's: the dashboards, the alert
# rules, and the per-environment scrapes of the data stores.
#
# ## The environment argument does NOT create a second stack
#
# There is one `observability` namespace and one of everything in it, serving both
# environments with `k8s_namespace_name` as a label (ADR-047 §1). The argument
# selects a SIZING file and renders the per-environment ServiceMonitors. Running it
# twice with different arguments is legitimate — a cluster with both environments
# needs both sets of scrapes — but the second run resizes the stack, so it refuses
# to shrink a production install down to staging's numbers unless told to.
#
# ## The contract, as everywhere in infra/
#
# Running it twice does the same thing as running it once, and the second run
# prints what it skipped. Every install is `helm upgrade --install` at a pinned
# chart version with `--rollback-on-failure`.
#
# ## Prerequisites
#
#   infra/k8s/bootstrap/03-apply-cluster-config.sh   the `observability` namespace,
#                                                    its quota and its NetworkPolicies
#   infra/k8s/bootstrap/04-install-addons.sh         helm
#
# For email and Telegram notifications, see `docs/ALERTS.md`: without the credentials
# this installs a degraded Alertmanager whose routes go nowhere, says so loudly,
# and `02-verify.sh` fails the notification check until they are supplied.

source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

require_cmd kubectl helm
require_reachable_cluster

SKIP_STORES=0
SCRAPES_ONLY=0
RULES_ONLY=0
ARGS=()
for arg in "$@"; do
  case "$arg" in
    --skip-stores) SKIP_STORES=1 ;;
    --scrapes-only) SCRAPES_ONLY=1 ;;
    --rules-only) RULES_ONLY=1 ;;
    -*) die "unknown flag: ${arg}" ;;
    *) ARGS+=("$arg") ;;
  esac
done
((SKIP_STORES && SCRAPES_ONLY)) &&
  die '--skip-stores and --scrapes-only ask for opposite things.'
# Each `*-only` flag stops the run at a different point, so two of them together is
# a request the script cannot honour rather than one it can narrow.
((RULES_ONLY && (SCRAPES_ONLY || SKIP_STORES))) &&
  die '--rules-only applies the alert rules and nothing else; it takes no companion.'
require_env_arg "${ARGS[0]-}"

log "observability stack for ${JEIGER_ENV} (namespace ${OBS_NAMESPACE})"

# ---------------------------------------------------------------------------
# The namespace has to exist ALREADY
# ---------------------------------------------------------------------------
# `helm --create-namespace` would make one, and that is exactly the failure P36's
# 00-namespaces.yaml exists to prevent: a namespace created by Helm arrives with no
# Pod Security labels, admission labels are not retroactive, and the pods already
# running stay running. So this asserts rather than creates, and names the script
# that does create it.
if ! kube get namespace "$OBS_NAMESPACE" >/dev/null 2>&1; then
  die "namespace ${OBS_NAMESPACE} does not exist.
Run infra/k8s/bootstrap/03-apply-cluster-config.sh first — it creates the
namespace WITH its Pod Security Standard labels, its ResourceQuota and its
NetworkPolicies. A namespace Helm created would have none of them."
fi

enforced="$(kube get namespace "$OBS_NAMESPACE" \
  -o jsonpath='{.metadata.labels.pod-security\.kubernetes\.io/enforce}' 2>/dev/null || true)"
[[ $enforced == 'restricted' ]] ||
  warn "${OBS_NAMESPACE} enforces '${enforced:-nothing}', expected restricted."

# ---------------------------------------------------------------------------
# …and so does the StorageClass
# ---------------------------------------------------------------------------
# Prometheus, Alertmanager, Grafana, Tempo and Loki each take a PVC on
# `jeiger-data`, which is a CLUSTER-SCOPED object defined by the data layer
# (`infra/k8s/data/manifests/00-storageclass.yaml`) — it wraps k3s's `local-path`
# with `reclaimPolicy: Retain` so deleting a PVC cannot delete a database.
#
# Asserted rather than created, because it belongs to that layer and two owners of
# one cluster-scoped object is how they start disagreeing. Asserted AT ALL because
# the failure is slow and silent: `helm` reports success, the pods sit `Pending`
# with `pod has unbound immediate PersistentVolumeClaims`, and nothing connects
# that to a missing StorageClass. Measured — that is exactly how the first install
# with `--skip-stores` failed.
if ! kube get storageclass jeiger-data >/dev/null 2>&1; then
  die "the 'jeiger-data' StorageClass does not exist, and five of the workloads here
need a PersistentVolume. Without it every one of them sits Pending with
'unbound immediate PersistentVolumeClaims', and Helm reports success.

It belongs to the data layer, so either deploy that:

  infra/k8s/data/02-deploy.sh ${JEIGER_ENV}

or, for a cluster that runs only the observability stack, apply the one manifest:

  kubectl apply -f infra/k8s/data/manifests/00-storageclass.yaml"
fi

# ---------------------------------------------------------------------------
# Guard against resizing a production install down to staging's numbers
# ---------------------------------------------------------------------------
# One stack, two sizing files — so `01-install.sh staging` on a cluster that has
# already been installed as `prod` would halve Prometheus's memory and its
# retention. That is a real risk and an easy mistake, so it is refused rather than
# warned about.
readonly SIZING_LABEL='jeiger.com/observability-sizing'
existing_sizing="$(kube get namespace "$OBS_NAMESPACE" \
  -o "jsonpath={.metadata.labels.${SIZING_LABEL//./\\.}}" 2>/dev/null || true)"
if [[ -n $existing_sizing && $existing_sizing != "$JEIGER_ENV" ]]; then
  if [[ $existing_sizing == 'prod' && $JEIGER_ENV == 'staging' ]] &&
    ((!SCRAPES_ONLY && !RULES_ONLY)); then
    die "this cluster's observability stack is sized for PROD and you asked for staging.
There is one stack for both environments (ADR-047 §1), so this would shrink
Prometheus's memory and cut its retention from ${PROMETHEUS_RETENTION}.

If you meant to add STAGING's store scrapes to a production stack — which is the
normal thing to want on a cluster running both — that is:

  ./01-install.sh staging --scrapes-only

If you really do mean to resize the stack down, remove the label first:

  kubectl label namespace ${OBS_NAMESPACE} ${SIZING_LABEL}-"
  fi
  ((SCRAPES_ONLY || RULES_ONLY)) ||
    warn "the stack was sized for '${existing_sizing}'; resizing to '${JEIGER_ENV}'."
fi

# ---------------------------------------------------------------------------
# Grafana's admin password
# ---------------------------------------------------------------------------
# Generated on first install and never regenerated, because rotating it on every
# run would invalidate the password an operator has in their password manager.
#
# `openssl rand` rather than $RANDOM: this is a credential.
ensure_grafana_secret() {
  if kube -n "$OBS_NAMESPACE" get secret grafana-admin >/dev/null 2>&1; then
    skip 'grafana-admin already exists (not rotated)'
    return 0
  fi
  require_cmd openssl
  local password
  password="$(openssl rand -base64 24 | tr -d '\n/+=' | cut -c1-24)"
  kube -n "$OBS_NAMESPACE" create secret generic grafana-admin \
    --from-literal=admin-user=admin \
    --from-literal=admin-password="$password"
  log 'created grafana-admin. Read it with:'
  printf '\n  kubectl -n %s get secret grafana-admin -o jsonpath="{.data.admin-password}" | base64 -d\n\n' \
    "$OBS_NAMESPACE"
  warn 'on a real cluster, seal this instead — see infra/k8s/bootstrap/docs/SEALED-SECRETS.md'
}

# ---------------------------------------------------------------------------
# Alertmanager routing
# ---------------------------------------------------------------------------
# Two Secrets, and the split is the point:
#
#   alertmanager-jeiger        the ROUTING — rendered from
#                              config/alertmanager.yaml.tmpl. Carries addresses,
#                              not credentials, and is what
#                              `alertmanagerSpec.configSecret` reads.
#   alertmanager-credentials   the SMTP password and the Telegram bot token, as
#                              FILES, mounted by `alertmanagerSpec.secrets`.
#
# If the credentials are not supplied, a DEGRADED routing is installed: every
# route goes to `jeiger-null`, so Alertmanager starts and the alerts are visible
# in its UI, and `02-verify.sh` fails the notification check. The alternative —
# installing the real config with empty credential files — makes Alertmanager
# refuse to load its configuration and look broken for a reason nothing explains.
ALERT_VARS=(
  ALERT_EMAIL_TO ALERT_EMAIL_FROM ALERT_SMTP_SMARTHOST ALERT_SMTP_USERNAME
  ALERT_TELEGRAM_CHAT_ID
)

# Where each half comes from on a real cluster (TASK-108z, the v0.6.0 gate):
#   the ROUTING (addresses, relay, chat; no credential) from the committed
#   config/alerting.<env>.env, for any ALERT_* not already in the environment;
#   the CREDENTIALS from the committed SealedSecret below (strict scope,
#   seal.sh), unless ALERT_SMTP_PASSWORD and ALERT_TELEGRAM_BOT_TOKEN are in
#   the environment, which is how a local or rehearsal install supplies them.
readonly ALERTING_ENV_FILE="${OBS_DIR}/config/alerting.${JEIGER_ENV}.env"
readonly SEALED_CREDENTIALS="${OBS_DIR}/../k8s/secrets/${OBS_NAMESPACE}/alertmanager-credentials.sealedsecret.yaml"

# load_alerting_env — the routing file's ALERT_* values, each only if unset.
# It may never carry a credential: those are sealed, not committed.
load_alerting_env() {
  [[ -f $ALERTING_ENV_FILE ]] || return 0
  local line key value
  while IFS= read -r line || [[ -n $line ]]; do
    [[ $line =~ ^[[:space:]]*(#|$) ]] && continue
    [[ $line =~ ^(ALERT_[A-Z_]+)=(.*)$ ]] || die "${ALERTING_ENV_FILE}: not KEY=VALUE: ${line}"
    key="${BASH_REMATCH[1]}"
    value="${BASH_REMATCH[2]}"
    case "$key" in
      ALERT_SMTP_PASSWORD | ALERT_TELEGRAM_BOT_TOKEN | ALERT_WATCHDOG_URL)
        die "${ALERTING_ENV_FILE} names ${key}: a credential is sealed, never committed." ;;
    esac
    value="${value#\'}" && value="${value%\'}"
    [[ -n ${!key-} ]] || export "${key}=${value}"
  done <"$ALERTING_ENV_FILE"
}

# check_telegram_chat_id — the chat ID is rendered into the template unquoted
# (Alertmanager's `chat_id` is an int; a group's is negative), so anything but
# an integer is refused here rather than spliced into the YAML.
check_telegram_chat_id() {
  [[ -z ${ALERT_TELEGRAM_CHAT_ID-} || $ALERT_TELEGRAM_CHAT_ID =~ ^-?[0-9]+$ ]] ||
    die "ALERT_TELEGRAM_CHAT_ID must be an integer (a group's is negative), not: ${ALERT_TELEGRAM_CHAT_ID}"
}

# credentials_source — `env`, `sealed` or nothing.
credentials_source() {
  if [[ -n ${ALERT_SMTP_PASSWORD-} && -n ${ALERT_TELEGRAM_BOT_TOKEN-} ]]; then
    printf env
  elif [[ -f $SEALED_CREDENTIALS ]]; then
    printf sealed
  fi
}

alerting_configured() {
  local name
  for name in "${ALERT_VARS[@]}"; do
    [[ -n ${!name-} ]] || return 1
  done
  [[ -n "$(credentials_source)" ]]
}

# sealed_credentials_ready — the controller has unsealed it: the Secret is
# owned by the SealedSecret and both files are non-empty. Values never printed.
sealed_credentials_ready() {
  local owner key
  owner="$(kube -n "$OBS_NAMESPACE" get secret alertmanager-credentials \
    -o 'jsonpath={.metadata.ownerReferences[?(@.kind=="SealedSecret")].name}' 2>/dev/null)" || return 1
  [[ $owner == alertmanager-credentials ]] || return 1
  for key in smtp-password telegram-bot-token; do
    [[ -n "$(kube -n "$OBS_NAMESPACE" get secret alertmanager-credentials \
      -o "jsonpath={.data.${key}}" 2>/dev/null)" ]] || return 1
  done
}

# watchdog_url_present — the optional third credential, the AWS relay's
# heartbeat URL (TASK-235). Asked after the credentials are applied.
watchdog_url_present() {
  [[ -n "$(kube -n "$OBS_NAMESPACE" get secret alertmanager-credentials \
    -o 'jsonpath={.data.watchdog-url}' 2>/dev/null)" ]]
}

# apply_sealed_credentials — the committed SealedSecret, taking over the plain
# Secret an earlier (degraded) install created: the controller overwrites an
# existing Secret only when it carries sealedsecrets.bitnami.com/managed=true
# (sealed-secrets README, "Managing existing secrets").
apply_sealed_credentials() {
  if kube -n "$OBS_NAMESPACE" get secret alertmanager-credentials >/dev/null 2>&1; then
    kube -n "$OBS_NAMESPACE" annotate secret alertmanager-credentials \
      sealedsecrets.bitnami.com/managed=true --overwrite >/dev/null
  fi
  kube apply -f "$(hostpath "$SEALED_CREDENTIALS")"
  retry 30 2 -- sealed_credentials_ready ||
    die "alertmanager-credentials did not unseal from ${SEALED_CREDENTIALS}.
The controller's log says why (\`kubectl -n kube-system logs deploy/sealed-secrets-controller\`);
a seal made against another cluster, name or namespace is the usual cause."
}

ensure_alertmanager_config() {
  local tmp
  tmp="$(mktemp -d)"
  # `RETURN` rather than `EXIT`: the trap belongs to this function, and an EXIT
  # trap set here would be replaced by the next function's.
  trap 'rm -rf "$tmp"' RETURN

  load_alerting_env
  check_telegram_chat_id
  if alerting_configured; then
    log 'rendering the Alertmanager routing with email and Telegram'
    render "${OBS_DIR}/config/alertmanager.yaml.tmpl" "${ALERT_VARS[@]}" \
      >"${tmp}/alertmanager.yaml"

    if [[ "$(credentials_source)" == sealed ]]; then
      log "credentials: the SealedSecret ${SEALED_CREDENTIALS#"${OBS_DIR}/../"}"
      apply_sealed_credentials
    else
      # The credentials, as files. `--from-literal` with a trailing newline would
      # put one inside the password Alertmanager reads, so `printf` without `\n`.
      printf '%s' "$ALERT_SMTP_PASSWORD" >"${tmp}/smtp-password"
      printf '%s' "$ALERT_TELEGRAM_BOT_TOKEN" >"${tmp}/telegram-bot-token"
      local -a watchdog=()
      if [[ -n ${ALERT_WATCHDOG_URL-} ]]; then
        printf '%s' "$ALERT_WATCHDOG_URL" >"${tmp}/watchdog-url"
        watchdog=(--from-file="watchdog-url=$(hostpath "${tmp}/watchdog-url")")
      fi
      kube -n "$OBS_NAMESPACE" create secret generic alertmanager-credentials \
        --from-file="smtp-password=$(hostpath "${tmp}/smtp-password")" \
        --from-file="telegram-bot-token=$(hostpath "${tmp}/telegram-bot-token")" \
        "${watchdog[@]}" \
        --dry-run=client -o yaml | kube apply -f -
    fi
  else
    warn 'ALERT_* are not all set — installing a DEGRADED Alertmanager.'
    warn 'Every route will go nowhere. See docs/ALERTS.md. 02-verify.sh will fail.'
    # A minimal config rather than the template with blanks: this one is VALID and
    # obviously inert, so an operator reading `kubectl get secret` sees at a glance
    # that notifications are not configured.
    cat >"${tmp}/alertmanager.yaml" <<'DEGRADED'
# DEGRADED — installed by infra/observability/01-install.sh because the ALERT_*
# environment variables were not set. Alerts fire and are visible in the
# Alertmanager UI; nothing is notified. See infra/observability/docs/ALERTS.md.
global:
  resolve_timeout: 10m
route:
  receiver: jeiger-null
  group_by: ['alertname', 'cluster', 'namespace', 'service']
  group_wait: 30s
  group_interval: 5m
  repeat_interval: 4h
receivers:
  - name: jeiger-null
DEGRADED
    # The mounted Secret still has to exist — `alertmanagerSpec.secrets` names it,
    # and a missing Secret leaves the pod stuck in `ContainerCreating` for ever
    # with no message that says why. Never over a sealed one: that is the real
    # credential, and only the routing is missing.
    if sealed_credentials_ready; then
      warn 'alertmanager-credentials is sealed and unsealed, but the routing ALERT_* are not all set.'
    else
      kube -n "$OBS_NAMESPACE" create secret generic alertmanager-credentials \
        --from-literal=smtp-password= \
        --from-literal=telegram-bot-token= \
        --dry-run=client -o yaml | kube apply -f -
    fi
  fi

  # The Watchdog heartbeat needs `watchdog-url` (infra/aws/jeiger-alert-relay.yaml,
  # docs/ALERTS.md). Without it the route goes nowhere rather than failing every
  # minute; the template's header says why.
  if grep -q '# WATCHDOG_ROUTE' "${tmp}/alertmanager.yaml" && ! watchdog_url_present; then
    warn 'alertmanager-credentials has no watchdog-url — Watchdog stays on the host (jeiger-null).'
    sed -i 's/receiver: jeiger-watchdog # WATCHDOG_ROUTE/receiver: jeiger-null # WATCHDOG_ROUTE: no watchdog-url/' \
      "${tmp}/alertmanager.yaml"
  fi

  kube -n "$OBS_NAMESPACE" create secret generic alertmanager-jeiger \
    --from-file="alertmanager.yaml=$(hostpath "${tmp}/alertmanager.yaml")" \
    --dry-run=client -o yaml | kube apply -f -
}

# ---------------------------------------------------------------------------
# The five charts
# ---------------------------------------------------------------------------
# A release left mid-operation blocks every later run with a message that names no
# remedy:
#
#   Error: UPGRADE FAILED: another operation (install/upgrade/rollback) is in progress
#
# It happens when a `helm upgrade --install` is interrupted — Ctrl-C, a CI timeout, a
# laptop closing. `--rollback-on-failure` cannot help on a FIRST install, because
# there is no revision to roll back to, so the release sits in `pending-install` for
# ever and the "running it twice is a no-op" contract this directory claims is
# broken until somebody knows the trick.
#
# So it is detected and named, rather than left for the next person to look up.
# Deliberately NOT fixed automatically: `helm uninstall` on a pending-UPGRADE would
# take down a working release, and which of the two states it is in decides the
# remedy.
assert_no_pending_release() {
  local release="$1" namespace="$2" status
  # `|| true` IS LOAD-BEARING, and its absence is a genuinely nasty failure.
  # `helm status` exits 1 for a release that does not exist — which is the normal
  # case on a first install — and with `pipefail` that makes the whole pipeline
  # fail, the assignment fail, and `set -e` abort the script. The symptom is an
  # installer that prints its first three lines and stops, having installed
  # nothing, with no error message at all.
  status="$( (helm status "$release" --namespace "$namespace" -o json 2>/dev/null || true) |
    sed -n 's/.*"status":"\([a-z-]*\)".*/\1/p' | head -1)"
  case "$status" in
    pending-install)
      die "the ${release} release is stuck in 'pending-install' — an earlier run was
interrupted before it finished. Nothing was successfully installed, so removing it
is safe:

  helm uninstall ${release} --namespace ${namespace} --wait

then run this script again."
      ;;
    pending-upgrade | pending-rollback)
      die "the ${release} release is stuck in '${status}' — an earlier upgrade was
interrupted. A PREVIOUS REVISION IS PROBABLY STILL SERVING, so do not uninstall.
Put it back on the last good revision instead:

  helm history ${release} --namespace ${namespace}
  helm rollback ${release} <last-deployed-revision> --namespace ${namespace} --wait

then run this script again."
      ;;
  esac
}

# add_repo <alias> <url>
#
# A helper rather than four copies, because THE ALIAS AND THE URL HAVE TO AGREE and
# two of these moved house in 2026: Tempo's chart is deprecated in `grafana` and
# maintained in `grafana-community`, and `grafana/loki` became the Enterprise
# chart while OSS moved to the community fork (versions.env has the notices).
# An install that added `grafana` and then referenced `grafana-community/loki`
# fails with "repo grafana-community not found"; one that added the right URL under
# the alias `grafana` would install the WRONG CHART and succeed.
add_repo() {
  helm repo add "$1" "$2" --force-update >/dev/null
  helm repo update "$1" >/dev/null
}

install_kube_prometheus_stack() {
  assert_no_pending_release "$KPS_RELEASE" "$OBS_NAMESPACE"
  log "kube-prometheus-stack ${KPS_CHART_VERSION} (operator ${PROMETHEUS_OPERATOR_VERSION})"
  add_repo prometheus-community "$KPS_CHART_REPO"
  helm_install "$KPS_RELEASE" "prometheus-community/${KPS_CHART_NAME}" \
    "$KPS_CHART_VERSION" "$OBS_NAMESPACE" \
    --values "$(hostpath "${OBS_DIR}/values/kube-prometheus-stack.values.yaml")" \
    --values "$(hostpath "${OBS_DIR}/values/kube-prometheus-stack.${JEIGER_ENV}.values.yaml")" \
    --timeout 15m
}

install_tempo() {
  assert_no_pending_release "${TEMPO_RELEASE}" "$OBS_NAMESPACE"
  log "tempo ${TEMPO_VERSION} (chart ${TEMPO_CHART_VERSION}, grafana-community)"
  add_repo grafana-community "$TEMPO_CHART_REPO"
  helm_install "$TEMPO_RELEASE" "grafana-community/${TEMPO_CHART_NAME}" \
    "$TEMPO_CHART_VERSION" "$OBS_NAMESPACE" \
    --values "$(hostpath "${OBS_DIR}/values/tempo.values.yaml")"
}

install_loki() {
  assert_no_pending_release "${LOKI_RELEASE}" "$OBS_NAMESPACE"
  log "loki ${LOKI_VERSION} (chart ${LOKI_CHART_VERSION}, grafana-community)"
  add_repo grafana-community "$LOKI_CHART_REPO"
  helm_install "$LOKI_RELEASE" "grafana-community/${LOKI_CHART_NAME}" \
    "$LOKI_CHART_VERSION" "$OBS_NAMESPACE" \
    --values "$(hostpath "${OBS_DIR}/values/loki.values.yaml")"
}

# Alloy's config is a FILE, not a chart value, because the chart renders
# `configMap.content` through Helm's `tpl` and the config contains a Go template.
# `config/alloy.alloy` has the whole argument.
install_alloy() {
  assert_no_pending_release "${ALLOY_RELEASE}" "$OBS_NAMESPACE"
  log 'the Alloy pipeline (config/alloy.alloy)'
  kube -n "$OBS_NAMESPACE" create configmap alloy-jeiger \
    --from-file="config.alloy=$(hostpath "${OBS_DIR}/config/alloy.alloy")" \
    --dry-run=client -o yaml | kube apply -f -

  log "alloy ${ALLOY_VERSION} (chart ${ALLOY_CHART_VERSION})"
  # Still `grafana` — the one of the three that did not move. See versions.env.
  add_repo grafana "$ALLOY_CHART_REPO"
  helm_install "$ALLOY_RELEASE" "grafana/${ALLOY_CHART_NAME}" \
    "$ALLOY_CHART_VERSION" "$OBS_NAMESPACE" \
    --values "$(hostpath "${OBS_DIR}/values/alloy.values.yaml")"
}

install_collector() {
  assert_no_pending_release "${OTELCOL_RELEASE}" "$OBS_NAMESPACE"
  log "opentelemetry-collector ${OTELCOL_VERSION} (chart ${OTELCOL_CHART_VERSION})"
  add_repo open-telemetry "$OTELCOL_CHART_REPO"
  helm_install "$OTELCOL_RELEASE" "open-telemetry/${OTELCOL_CHART_NAME}" \
    "$OTELCOL_CHART_VERSION" "$OBS_NAMESPACE" \
    --values "$(hostpath "${OBS_DIR}/values/otel-collector.values.yaml")"
}

# ---------------------------------------------------------------------------
# The parts that are JEIGER's rather than a chart's
# ---------------------------------------------------------------------------
apply_rules() {
  local file rendered
  for file in "${OBS_DIR}"/alerts/*.rules.yaml; do
    rendered="$(mktemp)"
    render "$file" OBS_NAMESPACE >"$rendered"
    log "rules: $(basename "$file")"
    # Server-side apply, like `apply_manifest`, but from a rendered temp file. The
    # operator's validating webhook checks every expression here, so a PromQL typo
    # is rejected now rather than loaded and skipped.
    kube apply --server-side --force-conflicts --field-manager=jeiger-observability \
      -f "$(hostpath "$rendered")"
    rm -f "$rendered"
  done
}

# The LogQL alerts (loki-rules/, TASK-108z): ConfigMaps the Loki chart's rules
# sidecar writes into the ruler's directory. No webhook validates LogQL on apply;
# 02-verify.sh asks Loki's /loki/api/v1/rules whether each group loaded.
apply_loki_rules() {
  local file rendered
  for file in "${OBS_DIR}"/loki-rules/*.rules.yaml; do
    rendered="$(mktemp)"
    render "$file" OBS_NAMESPACE >"$rendered"
    log "loki rules: $(basename "$file")"
    kube apply --server-side --force-conflicts --field-manager=jeiger-observability \
      -f "$(hostpath "$rendered")"
    rm -f "$rendered"
  done
}

apply_collector_scrape() {
  local rendered
  rendered="$(mktemp)"
  render "${OBS_DIR}/manifests/00-scrape-collector.yaml.tmpl" OBS_NAMESPACE >"$rendered"
  log 'the metrics bridge: Prometheus -> otel-collector:8889'
  kube apply --server-side --force-conflicts --field-manager=jeiger-observability \
    -f "$(hostpath "$rendered")"
  rm -f "$rendered"
}

apply_store_scrapes() {
  if ((SKIP_STORES)); then
    skip '--skip-stores: not scraping the data stores'
    return 0
  fi
  if ! kube get namespace "$DATA_NS" >/dev/null 2>&1; then
    warn "namespace ${DATA_NS} does not exist; skipping the store scrapes."
    warn 'Run infra/k8s/data/02-deploy.sh first, then re-run this script.'
    return 0
  fi
  local rendered
  rendered="$(mktemp)"
  render "${OBS_DIR}/manifests/10-scrape-stores.yaml.tmpl" \
    OBS_NAMESPACE DATA_NS JEIGER_ENV >"$rendered"
  log "store scrapes for ${DATA_NS}"
  kube apply --server-side --force-conflicts --field-manager=jeiger-observability \
    -f "$(hostpath "$rendered")"
  rm -f "$rendered"
}

# ---------------------------------------------------------------------------

# --scrapes-only stops after the per-environment objects, which is what makes a
# two-environment cluster possible without resizing the shared stack on every run.
if ((SCRAPES_ONLY)); then
  apply_store_scrapes
  log "store scrapes for ${DATA_NS} applied; the shared stack was not touched."
  exit 0
fi

# --rules-only is the same idea for the alert rules. The operator's validating
# webhook still checks every expression, so a PromQL typo is refused here exactly as
# it would be in a full run — the only thing skipped is the five helm upgrades.
if ((RULES_ONLY)); then
  apply_rules
  apply_loki_rules
  log 'alert rules re-applied; the charts were not touched.'
  log 'Prometheus reloads within a minute. ./02-verify.sh checks they loaded.'
  exit 0
fi

ensure_grafana_secret
ensure_alertmanager_config
install_kube_prometheus_stack

# The CRDs have to exist before anything applies a ServiceMonitor or a
# PrometheusRule, which is why the stack goes first and everything else follows.
# `helm_install` waits for the release, but a CRD becoming *established* in the API
# server's discovery cache lags the apply — so this waits on the thing that
# actually matters rather than sleeping.
log 'waiting for the Prometheus Operator CRDs'
for crd in servicemonitors.monitoring.coreos.com podmonitors.monitoring.coreos.com \
  prometheusrules.monitoring.coreos.com; do
  retry 30 5 -- kube get crd "$crd" >/dev/null 2>&1 || die "CRD ${crd} never appeared"
  kube wait --for=condition=Established "crd/${crd}" --timeout=120s >/dev/null
done

install_tempo
install_loki
install_alloy
install_collector

apply_collector_scrape
apply_store_scrapes
apply_rules
apply_loki_rules
"${OBS_DIR}/03-dashboards.sh"

# Record what this cluster is sized for, so a later run cannot quietly shrink it.
kube label namespace "$OBS_NAMESPACE" "${SIZING_LABEL}=${JEIGER_ENV}" --overwrite >/dev/null

printf '\n'
log 'installed:'
helm list --namespace "$OBS_NAMESPACE"
printf '\n'
log 'next: ./02-verify.sh, and then'
cat <<EOF

  kubectl -n ${OBS_NAMESPACE} port-forward svc/${KPS_RELEASE}-grafana 3000:80
  # http://localhost:3000 — user \`admin\`, password from the secret above

There is no Ingress for Grafana, Prometheus or Alertmanager, and that is
deliberate (ADR-047 §6): publishing Grafana needs an authentication decision no
document in this repository makes. A port-forward means access is a kubeconfig.
EOF
